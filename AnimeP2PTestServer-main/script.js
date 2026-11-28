// ============================================================
// Anime Share P2P — com reconexão automática
// ============================================================

// ---------- Áudio ----------

const TAXA_AUDIO_DESTINO = 48000;
let audioContext = null;
let audioWorkletNode = null;
let mediaStreamDestino = null;
let removerListenerAudio = null;

function lerAmostraPCM(view, offset, bits, isFloat) {
    if (isFloat && bits === 32) return view.getFloat32(offset, true);
    if (isFloat && bits === 64) return view.getFloat64(offset, true);

    switch (bits) {
        case 8:
            return (view.getUint8(offset) - 128) / 128;
        case 16:
            return view.getInt16(offset, true) / 32768;
        case 24: {
            let value = view.getUint8(offset) |
                (view.getUint8(offset + 1) << 8) |
                (view.getUint8(offset + 2) << 16);
            if (value & 0x800000) value |= 0xff000000;
            return value / 8388608;
        }
        case 32:
            return view.getInt32(offset, true) / 2147483648;
        default:
            throw new Error(`Formato PCM não suportado: ${bits} bits.`);
    }
}

function converterPCMParaStereo(buffer, meta = {}) {
    const bytes = buffer instanceof ArrayBuffer
        ? new Uint8Array(buffer)
        : ArrayBuffer.isView(buffer)
            ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
            : buffer?.type === 'Buffer' && Array.isArray(buffer.data)
                ? new Uint8Array(buffer.data)
                : null;

    if (!bytes) throw new Error('A captura retornou um bloco de áudio inválido.');

    const channels = Number(meta.channels) || 2;
    const bits = Number(meta.bitsPerSample) || 32;
    const sampleRate = Number(meta.sampleRate) || TAXA_AUDIO_DESTINO;
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
        throw new Error('Taxa de amostragem inválida.');
    }
    const isFloat = meta.isFloat === true;
    const bytesPerSample = bits / 8;

    if (!Number.isInteger(bytesPerSample) || bytesPerSample < 1 || channels < 1) {
        throw new Error('Metadados de áudio inválidos.');
    }

    const bytesPerFrame = bytesPerSample * channels;
    const frames = Math.floor(bytes.byteLength / bytesPerFrame);
    if (!frames) return new Float32Array(0);

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const stereo = new Float32Array(frames * 2);

    for (let frame = 0; frame < frames; frame++) {
        const frameOffset = frame * bytesPerFrame;
        const left = lerAmostraPCM(view, frameOffset, bits, isFloat);
        const right = channels > 1
            ? lerAmostraPCM(view, frameOffset + bytesPerSample, bits, isFloat)
            : left;
        stereo[frame * 2] = Number.isFinite(left) ? Math.max(-1, Math.min(1, left)) : 0;
        stereo[frame * 2 + 1] = Number.isFinite(right) ? Math.max(-1, Math.min(1, right)) : 0;
    }

    if (sampleRate === TAXA_AUDIO_DESTINO) return stereo;

    // Reamostragem linear para a taxa fixa do AudioContext.
    const outputFrames = Math.max(1, Math.round(frames * TAXA_AUDIO_DESTINO / sampleRate));
    const resampled = new Float32Array(outputFrames * 2);
    const ratio = sampleRate / TAXA_AUDIO_DESTINO;

    for (let frame = 0; frame < outputFrames; frame++) {
        const position = Math.min(frame * ratio, frames - 1);
        const index = Math.floor(position);
        const next = Math.min(index + 1, frames - 1);
        const fraction = position - index;

        for (let channel = 0; channel < 2; channel++) {
            const a = stereo[index * 2 + channel];
            const b = stereo[next * 2 + channel];
            resampled[frame * 2 + channel] = a + (b - a) * fraction;
        }
    }

    return resampled;
}

async function configurarPipelineDeAudio() {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) throw new Error('Este sistema não oferece suporte ao AudioContext.');

    audioContext = new AudioContextClass({ sampleRate: TAXA_AUDIO_DESTINO });
    mediaStreamDestino = audioContext.createMediaStreamDestination();

    await audioContext.audioWorklet.addModule('pcm-processor.js');
    audioWorkletNode = new AudioWorkletNode(audioContext, 'pcm-processor', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2]
    });
    audioWorkletNode.connect(mediaStreamDestino);
    await audioContext.resume();

    removerListenerAudio = window.electronAPI.onAudioChunk((buffer, meta) => {
        if (!audioWorkletNode) return;
        try {
            const samples = converterPCMParaStereo(buffer, meta);
            if (samples.length) {
                audioWorkletNode.port.postMessage({ samples }, [samples.buffer]);
            }
        } catch (error) {
            console.error('[audio] Falha ao processar PCM:', error);
            setStatus(`Falha no processamento do áudio: ${error.message}`, 'erro');
        }
    });
}

async function pararPipelineDeAudio() {
    if (removerListenerAudio) {
        removerListenerAudio();
        removerListenerAudio = null;
    }

    if (audioWorkletNode) {
        try { audioWorkletNode.disconnect(); } catch {}
        audioWorkletNode = null;
    }

    if (mediaStreamDestino) {
        mediaStreamDestino.stream.getTracks().forEach(track => track.stop());
        mediaStreamDestino = null;
    }

    if (audioContext) {
        const context = audioContext;
        audioContext = null;
        try { await context.close(); } catch {}
    }
}

// ---------- Configuração ----------
const PREFIXO = 'animeshare-';
const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TAMANHO_CODIGO = 5;
const MAX_BITRATE = 4_000_000;
const TIMEOUT_CONEXAO_MS = 10_000;

// Reconexão
const HEARTBEAT_MS = 3_000;
const HEARTBEAT_TIMEOUT_MS = 8_000;
const RECONECTAR_BASE_MS = 1_000;
const RECONECTAR_MAX_MS = 15_000;
const MAX_TENTATIVAS = 10;

const ICE_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
];

// ---------- Elementos ----------
const $ = id => document.getElementById(id);
const el = {
    myId: $('my-id'), btnCopy: $('btn-copy'), btnShare: $('btn-share'),
    btnConnect: $('btn-connect'), btnSound: $('btn-sound'), hostId: $('host-id'),
    video: $('video-player'), status: $('status'), viewers: $('viewers')
};

// ---------- Estado ----------
let peer = null, peerPronto = false, meuCodigo = '', papel = null;
let meuStream = null;
const chamadasAtivas = new Set();
const conexoesDados = new Set();

// Viewer
let hostConn = null, viewerCall = null, streamVazia = null;
let audioCtx = null, timeoutConexao = null;
let hostPeerIdAtual = null;

// Reconexão
let tentativasReconexao = 0;
let reconectando = false;
let heartbeatTimer = null;
let ultimoPong = 0;
let watchdogTimer = null;
let timerReconexao = null;
let timerIce = null;

// ---------- UI ----------
function setStatus(texto, tipo = '') {
    el.status.textContent = texto;
    el.status.className = tipo;
}

function atualizarUI() {
    const souHost = papel === 'host';
    const souViewer = papel === 'viewer';

    el.btnCopy.disabled = !peerPronto;
    el.btnShare.disabled = !peerPronto || souViewer;
    el.btnShare.textContent = souHost ? 'Parar transmissão' : '1. Compartilhar Tela (Host)';

    el.btnConnect.disabled = !peerPronto || souHost;
    el.btnConnect.textContent = souViewer ? 'Desconectar' : '2. Assistir (Viewer)';
    el.hostId.disabled = papel !== null;

    el.viewers.textContent = souHost ? `Espectadores conectados: ${chamadasAtivas.size}` : '';
    el.btnSound.hidden = !(souViewer && el.video.srcObject);
    el.btnSound.textContent = el.video.muted ? '🔊 Ativar som' : '🔇 Silenciar';
}

// ---------- Peer ----------
function gerarCodigo() {
    let c = '';
    const b = crypto.getRandomValues(new Uint8Array(TAMANHO_CODIGO));
    for (const x of b) c += ALFABETO[x % ALFABETO.length];
    return c;
}

async function iniciarPeer(tentativa = 0) {
    const codigo = gerarCodigo();
    const iceServers = window.electronAPI?.obterIceServers
        ? await window.electronAPI.obterIceServers()
        : ICE_SERVERS;
    peer = new Peer(PREFIXO + codigo, {
        config: {
            iceServers,
            iceTransportPolicy: 'all'
        }
    });

    peer.on('open', () => {
        meuCodigo = codigo;
        peerPronto = true;
        el.myId.textContent = codigo;
        setStatus('Pronto! Compartilhe sua tela ou cole o código de um host.', 'ok');
        atualizarUI();
    });

    peer.on('disconnected', () => {
        if (!peer.destroyed) {
            setStatus('Reconectando ao servidor de sinalização...');
            peer.reconnect();
        }
    });

    peer.on('error', err => {
        if (err.type === 'unavailable-id' && tentativa < 5) {
            peer.destroy();
            iniciarPeer(tentativa + 1).catch(error => {
                console.error('Falha ao recriar PeerJS:', error);
                setStatus(`Falha ao recriar conexão: ${error.message}`, 'erro');
            });
            return;
        }
        tratarErroPeer(err);
    });

    peer.on('connection', conn => {
        if (papel === 'viewer') return conn.close();

        conn.on('open', () => {
            conexoesDados.add(conn);
            conn.send({ tipo: meuStream ? 'iniciada' : 'aguardando' });
        });
        conn.on('data', msg => {
            if (msg?.tipo === 'ping') conn.send({ tipo: 'pong', t: msg.t });
        });
        conn.on('close', () => conexoesDados.delete(conn));
        conn.on('error', () => conexoesDados.delete(conn));
    });

    peer.on('call', call => {
        if (!meuStream) { call.close(); return; }

        call.answer(meuStream);
        chamadasAtivas.add(call);
        atualizarUI();

        const remover = () => { chamadasAtivas.delete(call); atualizarUI(); };
        call.on('close', remover);
        call.on('error', remover);
        setTimeout(() => limitarBitrate(call), 1000);
    });
}

function tratarErroPeer(err) {
    console.error('Erro do Peer:', err);
    const mensagens = {
        'peer-unavailable': 'Host não encontrado. Confira o código.',
        'network': 'Falha de rede.',
        'server-error': 'Servidor de sinalização não respondeu.',
        'socket-error': 'Conexão com o signaling perdida.',
        'socket-closed': 'Conexão com o signaling encerrada.',
        'browser-incompatible': 'Seu navegador não suporta WebRTC.',
        'invalid-id': 'Código inválido.'
    };
    const msg = mensagens[err.type] || `Erro: ${err.type || err.message}`;
    if (papel === 'viewer') sairDoViewer(msg, 'erro');
    else setStatus(msg, 'erro');
}

// ---------- Host ----------
function transmitir(msg) {
    conexoesDados.forEach(c => { if (c.open) c.send(msg); });
}

function limitarBitrate(call) {
    const pc = call.peerConnection;
    if (!pc) return;
    pc.getSenders().forEach(async sender => {
        if (sender.track?.kind !== 'video') return;
        try {
            const p = sender.getParameters();
            if (!p.encodings || !p.encodings.length) p.encodings = [{}];
            p.encodings[0].maxBitrate = MAX_BITRATE;
            await sender.setParameters(p);
        } catch (e) { console.warn(e); }
    });
}

async function iniciarTransmissao() {
    try {
        meuStream = await navigator.mediaDevices.getDisplayMedia({
            video: { frameRate: { ideal: 30 }, width: { ideal: 1920 } },
            audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
            systemAudio: 'include'
        });
    } catch (err) {
        setStatus('Você precisa permitir o compartilhamento de tela.', 'erro');
        meuStream = null;
        return;
    }

    papel = 'host';
    el.video.srcObject = meuStream;
    el.video.muted = true;
    meuStream.getVideoTracks()[0].addEventListener('ended', pararTransmissao);

    const temAudio = meuStream.getAudioTracks().length > 0;
    setStatus(temAudio
        ? `Transmitindo! Envie o código ${meuCodigo}.`
        : `Transmitindo SEM áudio. Código: ${meuCodigo}`, temAudio ? 'ok' : '');

    transmitir({ tipo: 'iniciada' });
    atualizarUI();
}

// Correção: Função limpa, sem código duplicado
function pararTransmissao() {
    if (!meuStream) return;

    meuStream.getTracks().forEach(t => t.stop());
    meuStream = null;

    // Para a captura no Electron
    if (window.electronAPI) {
        window.electronAPI.pararAudio().catch(() => {});
        pararPipelineDeAudio();
    }

    chamadasAtivas.forEach(c => { try { c.close(); } catch {} });
    chamadasAtivas.clear();
    transmitir({ tipo: 'encerrada' });
    
    el.video.srcObject = null;
    papel = null;
    setStatus('Transmissão encerrada.');
    atualizarUI();
}

// ---------- Viewer ----------
function criarStreamVazia() {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 2;
    canvas.getContext('2d').fillRect(0, 0, 2, 2);
    const v = canvas.captureStream(1).getVideoTracks()[0];
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const a = audioCtx.createMediaStreamDestination().stream.getAudioTracks()[0];
    return new MediaStream([v, a]);
}

function resolverIdDoHost(entrada) {
    const limpo = entrada.trim();
    if (limpo.toLowerCase().startsWith(PREFIXO)) return limpo.toLowerCase();
    return PREFIXO + limpo.toUpperCase();
}

function conectarAoHost() {
    const entrada = el.hostId.value.trim();
    if (!entrada) { setStatus('Digite o código do Host.', 'erro'); return; }

    hostPeerIdAtual = resolverIdDoHost(entrada);
    papel = 'viewer';
    streamVazia = criarStreamVazia();
    tentativasReconexao = 0;
    abrirCanalComHost();
    atualizarUI();
}

function abrirCanalComHost() {
    setStatus(reconectando ? 'Reconectando ao host...' : 'Conectando ao host...');
    atualizarUI();

    hostConn = peer.connect(hostPeerIdAtual, { reliable: true });

    clearTimeout(timeoutConexao);
    timeoutConexao = setTimeout(() => {
        if (papel === 'viewer' && !hostConn?.open) {
            agendarReconexao('Tempo esgotado ao conectar.');
        }
    }, TIMEOUT_CONEXAO_MS);

    hostConn.on('open', () => {
        clearTimeout(timeoutConexao);
        clearTimeout(timerReconexao);
        timerReconexao = null;
        tentativasReconexao = 0;
        reconectando = false;
        ultimoPong = Date.now();
        setStatus('Conectado ao host. Aguardando a transmissão...', 'ok');
        iniciarHeartbeat();
    });

    hostConn.on('data', msg => {
        if (papel !== 'viewer' || !msg) return;

        if (msg.tipo === 'pong') {
            ultimoPong = Date.now();
            return;
        }
        if (msg.tipo === 'ping') {
            hostConn.send({ tipo: 'pong', t: msg.t });
            return;
        }

        if (msg.tipo === 'iniciada') {
            ligarParaHost(hostPeerIdAtual);
        } else if (msg.tipo === 'aguardando') {
            setStatus('Conectado. O host ainda não começou a transmitir...');
        } else if (msg.tipo === 'encerrada') {
            fecharChamadaDoViewer();
            el.video.srcObject = null;
            setStatus('O host encerrou a transmissão. Aguardando ele iniciar de novo...');
            atualizarUI();
        }
    });

    hostConn.on('close', () => {
        if (papel === 'viewer') agendarReconexao('A conexão com o host caiu.');
    });

    hostConn.on('error', err => {
        console.error('Erro no canal de dados:', err);
        if (papel === 'viewer') agendarReconexao('Erro no canal de dados.');
    });
}

function iniciarHeartbeat() {
    pararHeartbeat();

    heartbeatTimer = setInterval(() => {
        if (!hostConn?.open) return;
        try {
            hostConn.send({ tipo: 'ping', t: Date.now() });
        } catch (e) { /* será detectado pelo watchdog */ }
    }, HEARTBEAT_MS);

    watchdogTimer = setInterval(() => {
        if (papel !== 'viewer' || reconectando) return;
        const silencio = Date.now() - ultimoPong;
        if (silencio > HEARTBEAT_TIMEOUT_MS) {
            agendarReconexao('Host parou de responder (possível oscilação de rede).');
        }
    }, 1000);
}

function pararHeartbeat() {
    clearInterval(heartbeatTimer);
    clearInterval(watchdogTimer);
    heartbeatTimer = watchdogTimer = null;
}

function agendarReconexao(motivo) {
    if (papel !== 'viewer' || reconectando) return;
    reconectando = true;
    pararHeartbeat();

    fecharChamadaDoViewer();
    if (hostConn) { try { hostConn.close(); } catch {} hostConn = null; }

    tentativasReconexao++;
    if (tentativasReconexao > MAX_TENTATIVAS) {
        reconectando = false;
        sairDoViewer(`Não foi possível reconectar após ${MAX_TENTATIVAS} tentativas. ${motivo}`, 'erro');
        return;
    }

    const espera = Math.min(RECONECTAR_BASE_MS * 2 ** (tentativasReconexao - 1), RECONECTAR_MAX_MS);
    setStatus(
        `⚠️ ${motivo} Reconectando em ${(espera / 1000).toFixed(0)}s ` +
        `(tentativa ${tentativasReconexao}/${MAX_TENTATIVAS})...`,
        'erro'
    );

    clearTimeout(timerReconexao);
    timerReconexao = setTimeout(() => {
        timerReconexao = null;
        if (papel !== 'viewer') return;
        abrirCanalComHost();
    }, espera);
}

function ligarParaHost(hostPeerId) {
    fecharChamadaDoViewer();
    setStatus(reconectando ? 'Restaurando vídeo...' : 'Recebendo transmissão...');

    const call = peer.call(hostPeerId, streamVazia);
    if (!call) {
        agendarReconexao('Não foi possível iniciar a chamada WebRTC.');
        return;
    }
    viewerCall = call;

    const pc = call.peerConnection;
    if (pc) {
        pc.addEventListener('iceconnectionstatechange', () => {
            const state = pc.iceConnectionState;
            console.log('[ICE]', state);
            if (viewerCall !== call) return;

            if (state === 'failed') {
                agendarReconexao('A conexão direta de vídeo falhou. Verifique a rede ou configure um servidor TURN.');
            } else if (state === 'disconnected') {
                clearTimeout(timerIce);
                timerIce = setTimeout(() => {
                    if (viewerCall === call && pc.iceConnectionState === 'disconnected') {
                        agendarReconexao('A conexão de vídeo permaneceu desconectada.');
                    }
                }, 5000);
            } else if (state === 'connected' || state === 'completed') {
                clearTimeout(timerIce);
                timerIce = null;
            }
        });
    }

    call.on('stream', remoteStream => {
        if (viewerCall !== call || el.video.srcObject === remoteStream) return;
        el.video.srcObject = remoteStream;
        el.video.muted = true;
        el.video.play().catch(e => console.warn('Autoplay bloqueado:', e));
        reconectando = false;
        tentativasReconexao = 0;
        clearTimeout(timerIce);
        timerIce = null;
        setStatus('Assistindo! Clique em "Ativar som" para ouvir.', 'ok');
        atualizarUI();
    });

    call.on('close', () => {
        if (viewerCall !== call) return;
        viewerCall = null;
        el.video.srcObject = null;
        if (papel === 'viewer') agendarReconexao('A transmissão foi encerrada.');
        atualizarUI();
    });

    call.on('error', err => {
        console.error('Erro na chamada:', err);
        if (viewerCall === call) agendarReconexao('Erro na chamada de vídeo.');
    });
}

function fecharChamadaDoViewer() {
    clearTimeout(timerIce);
    timerIce = null;
    if (!viewerCall) return;
    const call = viewerCall;
    viewerCall = null;
    try { call.close(); } catch {}
}

function sairDoViewer(mensagem, tipo = '') {
    clearTimeout(timeoutConexao);
    clearTimeout(timerReconexao);
    clearTimeout(timerIce);
    timerReconexao = timerIce = null;
    pararHeartbeat();
    reconectando = false;
    tentativasReconexao = 0;
    fecharChamadaDoViewer();

    if (hostConn) { const c = hostConn; hostConn = null; try { c.close(); } catch {} }
    if (streamVazia) { streamVazia.getTracks().forEach(t => t.stop()); streamVazia = null; }
    if (audioCtx) { audioCtx.close().catch(() => {}); audioCtx = null; }

    el.video.srcObject = null;
    papel = null;
    hostPeerIdAtual = null;
    setStatus(mensagem || 'Desconectado.', tipo);
    atualizarUI();
}

// ---------- Eventos ----------
el.btnShare.addEventListener('click', async () => {
    if (papel === 'host') {
        pararTransmissao();
        return;
    }

    if (window.electronAPI) {
        try {
            const janelas = await window.electronAPI.listarJanelas();
            const container = document.getElementById('lista-janelas');
            container.replaceChildren();

            if (!janelas.length) {
                container.textContent = 'Nenhuma janela disponível para captura.';
            }

            janelas.forEach(janela => {
                const btn = document.createElement('button');
                btn.className = 'secondary';
                btn.style.display = 'flex';
                btn.style.alignItems = 'center';
                btn.style.width = '100%';
                btn.style.marginBottom = '5px';

                const thumbnail = document.createElement('img');
                thumbnail.src = janela.thumbnail;
                thumbnail.alt = '';
                thumbnail.style.height = '30px';
                thumbnail.style.maxWidth = '54px';
                thumbnail.style.objectFit = 'contain';
                thumbnail.style.marginRight = '10px';

                const name = document.createElement('span');
                name.textContent = janela.name;
                btn.append(thumbnail, name);
                btn.addEventListener('click', () => iniciarTransmissaoElectron(janela.id));
                container.appendChild(btn);
            });

            document.getElementById('modal-janelas').classList.remove('hidden');
        } catch (error) {
            console.error('[capture] Falha ao listar janelas:', error);
            setStatus(`Não foi possível listar as janelas: ${error.message}`, 'erro');
        }
    } else {
        iniciarTransmissao();
    }
});

// Correção: Evento para fechar o modal
document.getElementById('btn-cancelar-janela').addEventListener('click', () => {
    document.getElementById('modal-janelas').classList.add('hidden');
});

async function iniciarTransmissaoElectron(sourceId) {
    let videoStream = null;

    try {
        document.getElementById('modal-janelas').classList.add('hidden');
        setStatus('Preparando captura da janela e do áudio isolado...');

        videoStream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
                mandatory: {
                    chromeMediaSource: 'desktop',
                    chromeMediaSourceId: sourceId,
                    maxWidth: 1920,
                    maxHeight: 1080,
                    maxFrameRate: 30
                }
            }
        });

        await configurarPipelineDeAudio();
        await window.electronAPI.iniciarAudio(sourceId);

        const audioTrack = mediaStreamDestino.stream.getAudioTracks()[0];
        const videoTrack = videoStream.getVideoTracks()[0];
        if (!audioTrack || !videoTrack) {
            throw new Error('A captura não criou as faixas de áudio e vídeo esperadas.');
        }

        meuStream = new MediaStream([videoTrack, audioTrack]);
        papel = 'host';
        el.video.srcObject = meuStream;
        el.video.muted = true;
        videoTrack.addEventListener('ended', pararTransmissao, { once: true });

        setStatus(`Transmitindo janela com áudio isolado! Código: ${meuCodigo}`, 'ok');
        transmitir({ tipo: 'iniciada' });
        atualizarUI();
    } catch (error) {
        console.error('Erro na captura Electron:', error);
        if (videoStream) videoStream.getTracks().forEach(track => track.stop());
        meuStream = null;
        papel = null;

        try { await window.electronAPI.pararAudio(); } catch {}
        await pararPipelineDeAudio();

        setStatus(error.message || 'Erro ao capturar a janela e seu áudio.', 'erro');
        atualizarUI();
    }
}

el.btnConnect.addEventListener('click', () => {
    if (papel === 'viewer') sairDoViewer('Desconectado.');
    else conectarAoHost();
});

el.hostId.addEventListener('keydown', e => {
    if (e.key === 'Enter' && papel === null) conectarAoHost();
});

el.btnSound.addEventListener('click', () => {
    el.video.muted = !el.video.muted;
    if (!el.video.muted && el.video.paused) el.video.play().catch(() => {});
    atualizarUI();
});

el.video.addEventListener('volumechange', atualizarUI);

el.btnCopy.addEventListener('click', async () => {
    try {
        await navigator.clipboard.writeText(meuCodigo);
        setStatus(`Código ${meuCodigo} copiado!`, 'ok');
    } catch { window.prompt('Copie o código:', meuCodigo); }
});

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || papel !== 'viewer') return;
    if (reconectando) return;

    if (viewerCall?.peerConnection) {
        const st = viewerCall.peerConnection.iceConnectionState;
        if (st === 'disconnected' || st === 'failed' || st === 'closed') {
            agendarReconexao('Conexão degradada após voltar do background.');
        } else {
            const silencio = Date.now() - ultimoPong;
            if (silencio > HEARTBEAT_TIMEOUT_MS) {
                agendarReconexao('Sem resposta do host.');
            }
        }
    }
});

window.addEventListener('online', () => {
    if (papel === 'viewer' && !reconectando) {
        const silencio = Date.now() - ultimoPong;
        if (silencio > HEARTBEAT_TIMEOUT_MS) agendarReconexao('Rede voltou após ficar offline.');
    }
});

window.addEventListener('offline', () => {
    if (papel === 'viewer') setStatus('📴 Você está offline. Aguardando rede...', 'erro');
});

window.addEventListener('beforeunload', () => {
    clearTimeout(timerReconexao);
    clearTimeout(timerIce);
    if (peer && !peer.destroyed) peer.destroy();
    if (window.electronAPI) window.electronAPI.pararAudio().catch(() => {});
    pararPipelineDeAudio();
});

// ---------- Início ----------
if (!navigator.mediaDevices?.getDisplayMedia && !window.electronAPI) {
    el.btnShare.title = 'Seu navegador não suporta captura de tela.';
}
atualizarUI();
iniciarPeer().catch(error => {
    console.error('Falha ao iniciar PeerJS:', error);
    setStatus(`Não foi possível iniciar a conexão: ${error.message}`, 'erro');
});
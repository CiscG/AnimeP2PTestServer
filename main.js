const {
    app,
    BrowserWindow,
    ipcMain,
    desktopCapturer
} = require('electron');
const {
    startCapture,
    stopCapture,
    getPidFromWindowHandle,
    isAvailable,
    getLoadError
} = require('electron-native-screenshare');
const path = require('path');

let win = null;
let capturaAtiva = false;

function criarJanela() {
    win = new BrowserWindow({
        width: 1280,
        height: 800,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        }
    });

    win.loadFile('index.html');

    win.on('closed', () => {
        pararCaptura();
        win = null;
    });
}

function pararCaptura() {
    if (!capturaAtiva) return;
    try {
        stopCapture();
    } catch (error) {
        console.error('[audio] Falha ao parar captura:', error);
    } finally {
        capturaAtiva = false;
    }
}

function obterPidDaJanela(sourceId) {
    if (typeof sourceId !== 'string') {
        throw new Error('A janela selecionada não possui um identificador válido.');
    }

    if (process.platform === 'linux' && (process.env.XDG_SESSION_TYPE || '').toLowerCase() === 'wayland') {
        throw new Error(
            'A captura de áudio isolado por aplicativo ainda não consegue identificar o processo nesta sessão Wayland. ' +
            'No Ubuntu, entre em uma sessão "Ubuntu on Xorg" para capturar somente o áudio da janela. ' +
            'O aplicativo não usará o áudio geral do sistema como alternativa.'
        );
    }

    const match = sourceId.match(/^window:(\d+):/);
    if (!match) {
        throw new Error('Não foi possível obter o identificador nativo da janela selecionada.');
    }

    const windowHandle = Number.parseInt(match[1], 10);
    if (!Number.isSafeInteger(windowHandle) || windowHandle <= 0) {
        throw new Error('O identificador nativo da janela é inválido.');
    }

    const pid = getPidFromWindowHandle(windowHandle);
    if (!Number.isSafeInteger(pid) || pid <= 0) {
        throw new Error(
            'Não foi possível identificar o processo dono desta janela. ' +
            'Verifique se a janela é compatível com captura de áudio por processo.'
        );
    }

    return pid;
}

app.whenReady().then(criarJanela);

app.on('before-quit', pararCaptura);

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) criarJanela();
});

ipcMain.handle('listar-janelas', async () => {
    const sources = await desktopCapturer.getSources({
        types: ['window'],
        thumbnailSize: { width: 240, height: 135 }
    });

    return sources
        .filter(source => source.name && source.name !== 'Anime Share P2P')
        .map(source => ({
            id: source.id,
            name: source.name,
            thumbnail: source.thumbnail.toDataURL()
        }));
});

ipcMain.handle('iniciar-audio', async (event, sourceId) => {
    if (!isAvailable()) {
        throw new Error(
            `O módulo nativo de áudio não está disponível: ${getLoadError() || 'motivo desconhecido'}`
        );
    }

    const pid = obterPidDaJanela(sourceId);
    pararCaptura();

    try {
        const iniciou = startCapture(pid, true, (audioData, meta) => {
            if (event.sender.isDestroyed()) return;
            event.sender.send('audio-chunk', audioData, meta);
        });

        if (!iniciou) {
            throw new Error('A biblioteca nativa não conseguiu iniciar a captura de áudio.');
        }

        capturaAtiva = true;
        return { ok: true, pid };
    } catch (error) {
        try { stopCapture(); } catch {}
        capturaAtiva = false;
        throw new Error(`Falha ao iniciar o áudio isolado: ${error.message}`);
    }
});

ipcMain.handle('parar-audio', () => {
    pararCaptura();
    return { ok: true };
});

ipcMain.handle('obter-ice-servers', () => {
    const servers = [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
    ];

    const turnUrls = (process.env.ANIMEP2P_TURN_URLS || '')
        .split(',')
        .map(value => value.trim())
        .filter(Boolean);

    if (turnUrls.length) {
        const turnServer = { urls: turnUrls };
        if (process.env.ANIMEP2P_TURN_USERNAME) {
            turnServer.username = process.env.ANIMEP2P_TURN_USERNAME;
        }
        if (process.env.ANIMEP2P_TURN_CREDENTIAL) {
            turnServer.credential = process.env.ANIMEP2P_TURN_CREDENTIAL;
        }
        servers.push(turnServer);
    }

    return servers;
});

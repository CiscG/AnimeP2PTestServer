# AnimeP2P — aplicativo Electron

Aplicativo P2P para transmitir uma janela com vídeo e áudio capturado por processo.

## Plataformas e requisitos

### Windows
- Windows 10 versão 2004 ou superior (necessário para WASAPI Process Loopback).
- O áudio é capturado pelo processo dono da janela selecionada. Se o jogo usa vários processos para renderizar áudio, o processo auxiliar também pode precisar ser identificado.

### Ubuntu / Linux
- PipeWire 0.3.26 ou superior.
- Bibliotecas de desenvolvimento para compilar o módulo nativo:
  ```bash
  sudo apt update
  sudo apt install -y build-essential python3 libpipewire-0.3-dev libx11-dev
  ```
- Para captura isolada do áudio por processo, use uma sessão **Ubuntu on Xorg**. O módulo nativo resolve o PID da janela pelo identificador X11 (`_NET_WM_PID`).
- Em sessão Wayland, o seletor de captura é controlado pelo portal/PipeWire e não fornece, neste fluxo, um identificador de processo compatível com `getPidFromWindowHandle`. O aplicativo informa a limitação e não troca silenciosamente para áudio geral do sistema.
- A captura é isolada por **processo**, não por handle de janela: se o mesmo processo emitir áudio por mais de uma janela, o áudio desse processo será capturado.

## Instalação e execução

```bash
npm ci
npm start
```

## Gerar instaladores

```bash
npm run dist
```

O `electron-builder` gera instalador NSIS para Windows e AppImage/DEB para Linux.

## Conectividade P2P e TURN

O aplicativo usa STUN público para descobrir endereços de conexão. Isso funciona em muitas redes, mas não garante conexão quando os dois participantes estão atrás de NAT restritivo, CGNAT ou firewall.

Para melhorar a conectividade, configure um servidor TURN (por exemplo, Coturn) e inicie o aplicativo com as variáveis de ambiente:

```bash
export ANIMEP2P_TURN_URLS="turn:turn.seudominio.com:3478?transport=udp,turn:turn.seudominio.com:3478?transport=tcp"
export ANIMEP2P_TURN_USERNAME="usuario"
export ANIMEP2P_TURN_CREDENTIAL="senha"
npm start
```

Configure as mesmas variáveis no host e no viewer. Se um dos lados não tiver TURN configurado, a conexão ainda poderá depender de um caminho direto disponível.

No Windows PowerShell:

```powershell
$env:ANIMEP2P_TURN_URLS = "turn:turn.seudominio.com:3478?transport=udp,turn:turn.seudominio.com:3478?transport=tcp"
$env:ANIMEP2P_TURN_USERNAME = "usuario"
$env:ANIMEP2P_TURN_CREDENTIAL = "senha"
npm start
```

Use credenciais TURN temporárias ou rotativas em produção. Não publique credenciais permanentes no repositório.

## Limitações conhecidas

- A captura de áudio isolado depende da disponibilidade do módulo nativo e da identificação correta do PID da janela.
- O modo navegador (`AnimeP2P` sem Electron) usa as APIs de compartilhamento do navegador; elas não garantem captura do áudio de um único processo.
- A mensagem `content.js ... watchUrlChange` não é gerada por arquivos deste repositório: não existe `content.js` no projeto. Verifique extensões do navegador ou scripts injetados por terceiros. Para isolar, teste o site em uma janela anônima com extensões desativadas.

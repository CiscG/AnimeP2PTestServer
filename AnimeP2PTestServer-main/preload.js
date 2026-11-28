const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
    listarJanelas: () => ipcRenderer.invoke('listar-janelas'),
    iniciarAudio: (sourceId) => ipcRenderer.invoke('iniciar-audio', sourceId),
    pararAudio: () => ipcRenderer.invoke('parar-audio'),
    obterIceServers: () => ipcRenderer.invoke('obter-ice-servers'),
    onAudioChunk: (callback) => {
        const listener = (_event, data, meta) => callback(data, meta);
        ipcRenderer.on('audio-chunk', listener);
        return () => ipcRenderer.removeListener('audio-chunk', listener);
    }
});

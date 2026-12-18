import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { InteractionRequestEnvelope } from '@pigcode/agent-native';
import { IPC, type VideoflowApi } from '@shared/ipc';

const api: VideoflowApi = {
  getHealth: () => ipcRenderer.invoke(IPC.appHealth),
  runDbRoundtrip: () => ipcRenderer.invoke(IPC.dbRoundtrip),
  listAdapters: () => ipcRenderer.invoke(IPC.agentListAdapters),
  detectAgent: (req) => ipcRenderer.invoke(IPC.agentDetect, req),
  getMcpStatus: () => ipcRenderer.invoke(IPC.mcpStatus),
  resolveInteraction: (req) => ipcRenderer.invoke(IPC.agentResolveInteraction, req),
  onInteraction: (listener) => {
    const wrapped = (_event: IpcRendererEvent, envelope: InteractionRequestEnvelope): void => {
      listener(envelope);
    };
    ipcRenderer.on(IPC.agentInteraction, wrapped);
    return () => {
      ipcRenderer.removeListener(IPC.agentInteraction, wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('videoflow', api);

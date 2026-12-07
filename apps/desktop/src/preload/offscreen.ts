import { contextBridge, ipcRenderer } from 'electron';

/**
 * 离屏抽帧与 WebCodecs 编码窗口专用最小预加载桥：
 * 通过 Chromium 结构化克隆 IPC 传递帧图像与调用参数，代替逐帧 `executeJavaScript` 拼接巨型脚本字符串，
 * 避免长视频导出时 V8 脚本编译缓存持续膨胀引发渲染进程 OOM，并消除逐帧 PNG 的 base64 往返开销。
 */
export interface OffscreenIpcBridge {
  onCall(listener: (payload: { id: number; method: string; args: unknown[] }) => void): () => void;
  reply(
    payload: { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string },
  ): void;
}

const bridge: OffscreenIpcBridge = {
  onCall(listener) {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: { id: number; method: string; args: unknown[] },
    ) => listener(payload);
    ipcRenderer.on('linetest:offscreen:call', handler);
    return () => {
      ipcRenderer.removeListener('linetest:offscreen:call', handler);
    };
  },
  reply(payload) {
    ipcRenderer.send('linetest:offscreen:reply', payload);
  },
};

contextBridge.exposeInMainWorld('__linetestOffscreenBridge', bridge);

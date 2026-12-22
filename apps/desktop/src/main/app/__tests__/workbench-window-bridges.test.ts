import { afterEach, expect, it, vi } from 'vitest';
import {
  resetWorkbenchWindowMocks,
  startWorkbenchApp as start,
} from './workbench-window-harness.js';

afterEach(resetWorkbenchWindowMocks);

it('试听经过工作台主帧鉴权，预加载校验入参与 WAV 响应，退出时注销通道', async () => {
  const {
    app,
    contents,
    handle,
    removeHandler,
    exposeInMainWorld,
    invoke,
    audio,
    previewSpeechProfile,
    previewAudioPreset,
  } = await start(true);
  await import('../../../preload/index.js');
  const bridge = exposeInMainWorld.mock.calls[0]?.[1];
  if (typeof bridge !== 'object' || !bridge.previewSpeechProfile || !bridge.previewAudioPreset)
    throw Error('缺少试听桥');
  const channels = ['workbench:preview-speech-profile', 'workbench:preview-audio-preset'];
  for (const channel of channels) {
    const handler = handle.mock.calls.find(([name]) => name === channel)?.[1];
    if (!handler) throw Error('缺少试听处理器');
    expect(() => handler({ sender: contents, senderFrame: { ...contents.mainFrame } })).toThrow(
      '拒绝',
    );
  }
  expect(previewSpeechProfile).not.toHaveBeenCalled();
  expect(previewAudioPreset).not.toHaveBeenCalled();
  await expect(bridge.previewSpeechProfile('', '示例')).rejects.toThrow();
  await expect(bridge.previewAudioPreset('sfx', 'cosmic_pad')).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
  await expect(bridge.previewSpeechProfile('speech-test', '示例')).resolves.toEqual(audio);
  await expect(bridge.previewAudioPreset('bgm', 'cosmic_pad')).resolves.toEqual(audio);
  expect(previewSpeechProfile).toHaveBeenCalledExactlyOnceWith('speech-test', '示例');
  expect(previewAudioPreset).toHaveBeenCalledExactlyOnceWith('bgm', 'cosmic_pad');
  previewSpeechProfile.mockReturnValueOnce({ reason: 'auth' });
  await expect(bridge.previewSpeechProfile('speech-test')).resolves.toEqual({ reason: 'auth' });
  for (const malformed of [
    { reason: 'raw-response' },
    { reason: 'auth', message: 'raw-response' },
  ]) {
    previewSpeechProfile.mockReturnValueOnce(malformed);
    await expect(bridge.previewSpeechProfile('speech-test')).rejects.toThrow();
  }
  previewAudioPreset.mockReturnValueOnce({ ...audio, mimeType: 'audio/mpeg' });
  await expect(bridge.previewAudioPreset('sfx', 'pop')).rejects.toThrow('试听音频响应无效');
  app.emit('before-quit', { preventDefault() {} });
  for (const channel of channels) expect(removeHandler).toHaveBeenCalledWith(channel);
});

it.each(['workbench:capture-windows', 'workbench:capture-events'])(
  '%s 只接收工作台主帧，退出时同步注销',
  async (channel) => {
    const { app, contents, handle, listCaptureWindows, readCaptureEvents, removeHandler } =
      await start(true);
    const invoke = handle.mock.calls.find(([name]) => name === channel)?.[1];
    if (!invoke) throw Error('缺少采集桥');
    expect(() => invoke({ sender: {}, senderFrame: contents.mainFrame }, 'id')).toThrow('拒绝');
    expect(() =>
      invoke({ sender: contents, senderFrame: { ...contents.mainFrame } }, 'id'),
    ).toThrow('拒绝');
    invoke({ sender: contents, senderFrame: contents.mainFrame }, 'id');
    if (channel === 'workbench:capture-windows')
      expect(listCaptureWindows).toHaveBeenCalledExactlyOnceWith();
    else expect(readCaptureEvents).toHaveBeenCalledExactlyOnceWith('id');
    contents.mainFrame.url = 'about:blank';
    expect(() => invoke({ sender: contents, senderFrame: contents.mainFrame }, 'id')).toThrow(
      '拒绝',
    );
    app.emit('before-quit', { preventDefault() {} });
    expect(removeHandler).toHaveBeenCalledWith(channel);
  },
);

it('媒体窄桥在调用宿主前核对发送窗口与主帧，退出时注销处理器', async () => {
  const { app, contents, handle, readAsset, removeHandler } = await start(true);
  const bridge = handle.mock.calls.find(([name]) => name === 'workbench:asset')?.[1];
  if (!bridge) throw Error('缺少媒体桥');
  for (const event of [
    { sender: {}, senderFrame: contents.mainFrame },
    { sender: contents, senderFrame: { ...contents.mainFrame } },
  ])
    expect(() => bridge(event, 'asset')).toThrow('拒绝');
  expect(readAsset).not.toHaveBeenCalled();
  bridge({ sender: contents, senderFrame: contents.mainFrame }, 'asset');
  expect(readAsset).toHaveBeenCalledExactlyOnceWith('asset');
  contents.mainFrame.url = 'about:blank';
  expect(() => bridge({ sender: contents, senderFrame: contents.mainFrame }, 'asset')).toThrow(
    '拒绝',
  );
  app.emit('before-quit', { preventDefault() {} });
  expect(removeHandler).toHaveBeenCalledWith('workbench:asset');
});

it('预加载只转发预定义的原生动作，并保留首个快照前收到的操作', async () => {
  const { ipcRenderer, exposeInMainWorld } = await start(true);
  await import('../../../preload/index.js');
  const subscribe = exposeInMainWorld.mock.calls.find(
    ([name]) => name === 'subscribeLinetestDesktopAction',
  )?.[1];
  if (typeof subscribe !== 'function') throw Error('缺少原生菜单订阅');
  ipcRenderer.emit('workbench:desktop-action', {}, 'open_settings');
  ipcRenderer.emit('workbench:desktop-action', {}, 'file:///synthetic');
  const listener = vi.fn();
  const unsubscribe = subscribe(listener);
  expect(listener).toHaveBeenCalledExactlyOnceWith('open_settings');
  ipcRenderer.emit('workbench:desktop-action', {}, 'start_capture');
  expect(listener).toHaveBeenLastCalledWith('start_capture');
  unsubscribe();
  ipcRenderer.emit('workbench:desktop-action', {}, 'open_settings');
  expect(listener).toHaveBeenCalledTimes(2);
});

it('在 app ready 前声明只读媒体特权协议，仅在工作台专用会话注册并在退出时注销，代理索引桥经主帧鉴权', async () => {
  const {
    app,
    contents,
    windows,
    handle,
    removeHandler,
    exposeInMainWorld,
    readVideoProxyIndex,
    reportProxyDecodeFailure,
    registerSchemesAsPrivileged,
    fromPartition,
    protocolHandle,
    protocolUnhandle,
  } = await start(true);
  expect(registerSchemesAsPrivileged).toHaveBeenCalledExactlyOnceWith([
    {
      scheme: 'linetest-media',
      privileges: {
        standard: true,
        secure: true,
        stream: true,
        supportFetchAPI: true,
        corsEnabled: true,
      },
    },
  ]);
  const main = [...windows.values()][0];
  expect(main?.options).toMatchObject({
    webPreferences: { partition: 'linetest-workbench' },
  });
  expect(fromPartition).toHaveBeenCalledWith('linetest-workbench');
  expect(protocolHandle).toHaveBeenCalledExactlyOnceWith('linetest-media', expect.any(Function));

  await import('../../../preload/index.js');
  const bridge = exposeInMainWorld.mock.calls[0]?.[1];
  if (typeof bridge !== 'object' || !bridge.readVideoProxyIndex) throw Error('缺少代理索引桥');
  const ipcHandler = handle.mock.calls.find(
    ([name]) => name === 'workbench:video-proxy-index',
  )?.[1];
  if (!ipcHandler) throw Error('缺少代理索引处理器');
  expect(() =>
    ipcHandler({ sender: contents, senderFrame: { ...contents.mainFrame } }, 'vid-1'),
  ).toThrow('拒绝');

  const validIndex = {
    version: 2 as const,
    sourceSha256: 'a'.repeat(64),
    proxySizeBytes: 512,
    sourceWidthPx: 1920,
    sourceHeightPx: 1080,
    ticksPerSecond: 60_000 as const,
    sourceFrameTicks: [0, 2000],
  };
  readVideoProxyIndex.mockResolvedValueOnce(validIndex);
  await expect(bridge.readVideoProxyIndex('vid-1')).resolves.toEqual(validIndex);
  expect(readVideoProxyIndex).toHaveBeenCalledExactlyOnceWith('vid-1');

  if (!bridge.reportProxyDecodeFailure) throw Error('缺少代理解码失败上报桥');
  const reportHandler = handle.mock.calls.find(
    ([name]) => name === 'workbench:report-proxy-decode-failure',
  )?.[1];
  if (!reportHandler) throw Error('缺少代理解码失败上报处理器');
  const reportPayload = { assetId: 'vid-1', sourceSha256: 'a'.repeat(64) };
  expect(() =>
    reportHandler({ sender: contents, senderFrame: { ...contents.mainFrame } }, reportPayload),
  ).toThrow('拒绝');
  await expect(bridge.reportProxyDecodeFailure(reportPayload)).resolves.toBeUndefined();
  expect(reportProxyDecodeFailure).toHaveBeenCalledExactlyOnceWith(reportPayload);
  await expect(
    bridge.reportProxyDecodeFailure({ assetId: 'vid-1', sourceSha256: 'bad-sha' }),
  ).rejects.toThrow();

  app.emit('before-quit', { preventDefault() {} });
  expect(removeHandler).toHaveBeenCalledWith('workbench:video-proxy-index');
  expect(removeHandler).toHaveBeenCalledWith('workbench:report-proxy-decode-failure');
  expect(protocolUnhandle).toHaveBeenCalledExactlyOnceWith('linetest-media');
});

it('素材详情只接受工作台主帧，预加载验证素材 ID 与返回投影，退出时注销', async () => {
  const { app, contents, handle, removeHandler, exposeInMainWorld, readAssetUnderstanding } =
    await start(true);
  await import('../../../preload/index.js');
  const bridge = exposeInMainWorld.mock.calls[0]?.[1];
  const channel = 'workbench:asset-understanding';
  const handler = handle.mock.calls.find(([name]) => name === channel)?.[1];
  if (!handler || typeof bridge !== 'object' || !bridge.readAssetUnderstanding)
    throw Error('缺少素材详情桥');
  for (const event of [
    { sender: {}, senderFrame: contents.mainFrame },
    { sender: contents, senderFrame: { ...contents.mainFrame } },
  ])
    expect(() => handler(event, 'asset', true)).toThrow('拒绝');
  await expect(bridge.readAssetUnderstanding('')).rejects.toThrow();
  expect(readAssetUnderstanding).not.toHaveBeenCalled();
  const valid = { shots: [], transcript: { status: 'no_audio' } };
  readAssetUnderstanding
    .mockResolvedValueOnce(valid)
    .mockResolvedValueOnce({ ...valid, file: '/private/path' });
  await expect(bridge.readAssetUnderstanding('asset', true)).resolves.toEqual(valid);
  expect(readAssetUnderstanding).toHaveBeenCalledExactlyOnceWith('asset', true);
  await expect(bridge.readAssetUnderstanding('asset')).rejects.toThrow();
  contents.mainFrame.url = 'about:blank';
  expect(() => handler({ sender: contents, senderFrame: contents.mainFrame }, 'asset')).toThrow(
    '拒绝',
  );
  app.emit('before-quit', { preventDefault() {} });
  expect(removeHandler).toHaveBeenCalledWith(channel);
});

it('语音指令只接收工作台主帧的有效请求，在启动和退出时清理残留', async () => {
  const {
    app,
    contents,
    handle,
    exposeInMainWorld,
    recognizeVoice,
    cleanVoiceRecordings,
    removeHandler,
    didQuit,
  } = await start(true);
  expect(cleanVoiceRecordings).toHaveBeenCalledOnce();
  await import('../../../preload/index.js');
  const bridge = exposeInMainWorld.mock.calls[0]?.[1];
  const channel = 'workbench:recognize-voice';
  const handler = handle.mock.calls.find(([name]) => name === channel)?.[1];
  if (typeof bridge !== 'object' || !bridge.recognizeVoice || !handler)
    throw Error('缺少语音输入桥');
  const input = { requestId: 'request', workId: 'work', bytes: new Uint8Array(48) };
  expect(() =>
    handler({ sender: contents, senderFrame: { ...contents.mainFrame } }, input),
  ).toThrow('拒绝');
  await expect(bridge.recognizeVoice({ ...input, bytes: new Uint8Array(0) })).rejects.toThrow();
  expect(recognizeVoice).not.toHaveBeenCalled();
  await expect(bridge.recognizeVoice(input)).resolves.toBe('慢一点');
  expect(recognizeVoice).toHaveBeenCalledExactlyOnceWith(input);
  app.quit();
  expect(removeHandler).toHaveBeenCalledWith(channel);
  await vi.waitFor(() => expect(didQuit).toHaveBeenCalledOnce());
  expect(cleanVoiceRecordings).toHaveBeenCalledTimes(2);
});

it('模型列表窄桥仅允许工作台主帧发送合法账号参数，拒绝包含厂商原始对象的响应', async () => {
  const {
    app,
    contents,
    handle,
    invoke,
    removeHandler,
    exposeInMainWorld,
    fetchBuiltinProviderModels,
  } = await start(true);
  await import('../../../preload/index.js');
  const api = exposeInMainWorld.mock.calls[0]?.[1];
  if (typeof api !== 'object' || !api.fetchBuiltinProviderModels) throw new Error('缺少模型列表桥');
  const channel = 'workbench:fetch-builtin-provider-models';
  const handler = handle.mock.calls.find(([name]) => name === channel)?.[1];
  if (!handler) throw new Error('未注册模型列表 IPC');
  expect(() => handler({ sender: contents, senderFrame: { ...contents.mainFrame } })).toThrow(
    '拒绝',
  );
  const provider = {
    id: 'account',
    name: '测试',
    provider: 'deepseek',
    enabled: true,
    enabledModelIds: [],
    customModels: [],
  };
  const input = { provider, preserveSecret: true };
  await expect(
    api.fetchBuiltinProviderModels({ ...input, provider: { ...provider, id: '' } }),
  ).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
  await expect(api.fetchBuiltinProviderModels(input)).resolves.toEqual(['model-1']);
  expect(fetchBuiltinProviderModels).toHaveBeenCalledExactlyOnceWith(input);
  fetchBuiltinProviderModels.mockReturnValueOnce([{ id: 'model-1', apiKey: 'synthetic' }]);
  await expect(api.fetchBuiltinProviderModels(input)).rejects.toThrow();
  app.emit('before-quit', { preventDefault() {} });
  expect(removeHandler).toHaveBeenCalledWith(channel);
});

it('打开结果经鉴权 IPC 原样送达，预加载按请求校验目标并拒绝缺失或畸形响应', async () => {
  const { app, dispatch, invoke, exposeInMainWorld } = await start(true);
  await import('../../../preload/index.js');
  const bridge = exposeInMainWorld.mock.calls[0]?.[1];
  if (typeof bridge !== 'object') throw Error('缺少预加载桥');
  const work = {
    opened: true,
    target: { workDirectory: '/synthetic/work', workId: 'id' },
  } as const;
  const course = { opened: true, target: { courseDirectory: '/synthetic/course' } } as const;
  dispatch
    .mockResolvedValueOnce(work)
    .mockResolvedValueOnce(course)
    .mockResolvedValueOnce({ opened: false });
  expect(await bridge.dispatch({ type: 'create_work', title: '作品' })).toEqual(work);
  expect(await bridge.dispatch({ type: 'open_course' })).toEqual(course);
  expect(await bridge.dispatch({ type: 'open_course_episode', episodeId: 'intro' })).toEqual({
    opened: false,
  });
  expect(await bridge.dispatch({ type: 'close_work' })).toBeUndefined();
  for (const malformed of [
    undefined,
    course,
    { opened: true },
    { opened: false, target: work.target },
    { opened: true, target: { workDirectory: '', workId: 'id' } },
  ]) {
    invoke.mockResolvedValueOnce(malformed);
    await expect(bridge.dispatch({ type: 'open_work' })).rejects.toThrow();
  }
  invoke.mockResolvedValueOnce(work);
  await expect(bridge.dispatch({ type: 'create_course', title: '课程' })).rejects.toThrow();
  app.emit('before-quit', { preventDefault() {} });
});

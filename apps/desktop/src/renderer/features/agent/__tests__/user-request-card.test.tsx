import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { AssetRecord, UserRequestCard } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import * as ui from '../../../shared/ui';
import * as wav from '../../../shared/media/wav-recorder';
import { ChatItemView } from '../stream/ChatItemView';

vi.mock('react', { spy: true });
afterEach(() => {
  vi.mocked(React.useLayoutEffect).mockReset();
  vi.mocked(React.useState).mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const pick: UserRequestCard['request'] = { type: 'pick_files', accept: ['image'], multiple: true };
const consent: UserRequestCard['request'] = { type: 'transcribe_consent', assetIds: ['a', 'b'] };
const voice: UserRequestCard['request'] = {
  type: 'record_voice',
  script: '大家好，欢迎来到海边。',
};
const assets: AssetRecord[] = ['a', 'b'].map((id) => ({
  id,
  kind: 'audio',
  licenseStatus: 'owned',
  sha256: id.repeat(64),
  durationTicks: 738000,
  location: { kind: 'external', path: '/private/访谈' + id + '.wav' },
}));

function render(
  request: UserRequestCard['request'],
  status: UserRequestCard['status'] = 'pending',
) {
  const send = vi.fn<Send>().mockResolvedValue(true);
  const buttons = vi.spyOn(ui, 'Button');
  const item: UserRequestCard = {
    kind: 'user_request',
    requestId: 'r',
    request,
    reason: '用于开场',
    status,
    ...(status === 'done' && { resultAssetIds: ['a', 'b', 'c'] }),
  };
  const html = renderToStaticMarkup(
    <ChatItemView item={item} assets={assets} send={send} previewId={undefined} />,
  );
  const actions = buttons.mock.calls.map(([props]) => props);
  buttons.mockRestore();
  return {
    html,
    send,
    click(label: string) {
      const props = actions.find((p) => p.children === label);
      if (!props?.onClick || props.disabled) throw new Error('无法点击' + label);
      Reflect.apply(props.onClick, undefined, []);
    },
  };
}

it.each([
  [pick, '导演请你从电脑里选素材', '已选 3 个素材'],
  [consent, '导演想把 2 个素材的音轨发到云端识别', '已同意发送'],
  [voice, '导演请你录一段口播', '已录好 12.3 秒'],
] as const)('展示 %s 说明、跳过按钮与只读终态', (request, title, done) => {
  const { html, click, send } = render(request);
  expect(html).toContain(title);
  expect(html).toContain('用于开场');
  click('先不了');
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: 'user_request_response',
    requestId: 'r',
    action: 'decline',
  });
  for (const [status, result] of [
    ['done', done],
    ['declined', '已跳过'],
  ] as const) {
    const settled = render(request, status).html;
    expect(settled).toContain(result);
    expect(settled).not.toContain('<button');
  }
});

it.each([
  ['start', '可以开始制作了吗？', '开始制作', '先不做', '已开始制作'],
  ['polish', '还要继续改吗？', '继续改', '就这样', '继续修改'],
] as const)(
  '%s 展示确认理由和对应按钮，结案只显示结果',
  (purpose, title, approve, decline, done) => {
    const request = { type: 'confirm', purpose } as const;
    const { html, click, send } = render(request);
    expect(html).toContain(title);
    expect(html).toContain('用于开场');
    expect(html.includes('想改稿子或画面，直接在下面输入。')).toBe(purpose === 'start');
    click(approve);
    click(decline);
    expect(send.mock.calls).toEqual([
      [{ type: 'user_request_response', requestId: 'r', action: 'approve' }],
      [{ type: 'user_request_response', requestId: 'r', action: 'decline' }],
    ]);
    for (const [status, result] of [
      ['done', done],
      ['declined', decline],
      ['replied', '已用文字回复'],
      ['superseded', '已被取代'],
    ] as const) {
      const settled = render(request, status).html;
      expect(settled).toContain(result);
      expect(settled).not.toContain('<button');
    }
  },
);

it('选择与同意都只发送操作和卡号，逐个展示文件名与云端范围', () => {
  const first = render(pick);
  first.click('选择文件…');
  expect(first.send).toHaveBeenCalledExactlyOnceWith({
    type: 'user_request_response',
    requestId: 'r',
    action: 'pick',
  });
  const second = render(consent);
  for (const label of [
    '访谈a.wav',
    '访谈b.wav',
    '音轨会发送到你在「设置 → 语音识别」里配置的云端服务，画面不会上传。',
  ])
    expect(second.html).toContain(label);
  expect(second.html).not.toContain('/private/');
  second.click('同意发送');
  expect(second.send).toHaveBeenCalledExactlyOnceWith({
    type: 'user_request_response',
    requestId: 'r',
    action: 'consent',
  });
});

function microphone() {
  const stopped = vi.fn();
  const close = vi.fn(async () => {});
  const stream = { getTracks: () => [{ stop: stopped }] };
  const processor = {
    connect: vi.fn(),
    disconnect: vi.fn(),
    onaudioprocess: null as
      ((ev: { inputBuffer: { getChannelData: () => Float32Array } }) => void) | null,
  };
  const getUserMedia = vi.fn(async () => stream);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal(
    'AudioContext',
    class {
      sampleRate = 8000;
      destination = {};
      close = close;
      async resume() {}
      createMediaStreamSource() {
        return { connect: vi.fn(), disconnect: vi.fn() };
      }
      createScriptProcessor() {
        return processor;
      }
    },
  );
  let cleanup: ReturnType<React.EffectCallback>;
  vi.mocked(React.useLayoutEffect).mockImplementation((setup) => {
    cleanup = setup();
  });
  return { processor, stopped, close, getUserMedia, stream, unmount: () => cleanup?.() };
}

it.each(['recording', 'requesting'] as const)(
  '录音卡在 %s 时卸载或折叠，关闭音频上下文并释放授权流',
  async (phase) => {
    const mic = microphone();
    let grant = () => {};
    if (phase === 'requesting')
      mic.getUserMedia.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            grant = () => resolve(mic.stream);
          }),
      );
    const { html, click, send } = render(voice);
    expect(html).toContain('大家好，欢迎来到海边。');
    click('开始录音');
    await vi.waitFor(() => expect(mic.getUserMedia).toHaveBeenCalledOnce());
    if (phase === 'recording') expect(mic.processor.onaudioprocess).toBeTypeOf('function');
    mic.unmount();
    grant();
    await vi.waitFor(() => expect(mic.stopped).toHaveBeenCalledOnce());
    expect(mic.close).toHaveBeenCalledOnce();
    expect(mic.processor.onaudioprocess).toBeNull();
    expect(send).not.toHaveBeenCalled();
  },
);

it('录音停止后可试听、重录，仅在用这段时回传 WAV', async () => {
  const mic = microphone();
  const stage = vi.fn();
  const renderVoice = (state: unknown) => {
    vi.mocked(React.useState)
      .mockImplementationOnce(() => [false, vi.fn()])
      .mockImplementationOnce(() => [state, stage]);
    return render(voice);
  };
  const start = renderVoice({ status: 'idle' });
  start.click('开始录音');
  await vi.waitFor(() => expect(mic.processor.onaudioprocess).toBeTypeOf('function'));
  const samples = new Float32Array(8000);
  mic.processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => samples } });
  const active = renderVoice(stage.mock.calls.at(-1)?.[0]);
  active.click('停止');
  expect(mic.stopped).toHaveBeenCalledOnce();
  expect(active.send).not.toHaveBeenCalled();
  const play = vi.fn(async () => {});
  const pause = vi.fn();
  vi.stubGlobal(
    'Audio',
    class {
      constructor(readonly src: string) {}
      play = play;
      pause = pause;
    },
  );
  const review = renderVoice(stage.mock.calls.at(-1)?.[0]);
  expect(review.html).toContain('1.0 秒');
  expect(review.html).toContain('重录');
  review.click('试听');
  expect(play).toHaveBeenCalledOnce();
  expect(review.send).not.toHaveBeenCalled();
  review.click('用这段');
  expect(pause).toHaveBeenCalledOnce();
  expect(review.send).toHaveBeenCalledExactlyOnceWith({
    type: 'user_request_response',
    requestId: 'r',
    action: 'recorded',
    wavBase64: wav.bytesToBase64(wav.encodeFloat32MonoToWav(samples, 8000)),
  });
  review.click('重录');
  await vi.waitFor(() => expect(mic.getUserMedia).toHaveBeenCalledTimes(2));
  review.click('先不了');
  expect(mic.stopped).toHaveBeenCalledTimes(2);
});

it('采样达到 48 MiB 时自动停止，裁切最后一块并等待用户确认', async () => {
  const mic = microphone();
  const encode = vi.spyOn(wav, 'encodeFloat32MonoToWav').mockReturnValue(new Uint8Array(44));
  const { click, send } = render(voice);
  click('开始录音');
  await vi.waitFor(() => expect(mic.processor.onaudioprocess).toBeTypeOf('function'));
  const feed = mic.processor.onaudioprocess;
  const samples = new Float32Array(4097);
  const limit = 48 * 1024 * 1024;
  for (let bytes = 0; bytes <= limit; bytes += samples.length * 2)
    feed?.({ inputBuffer: { getChannelData: () => samples } });
  expect(encode).toHaveBeenCalledOnce();
  const chunks = encode.mock.calls[0]?.[0];
  if (!chunks || chunks instanceof Float32Array) throw new Error('缺少采样块');
  expect(chunks.reduce((sum, chunk) => sum + chunk.length * 2, 0)).toBe(limit);
  expect(mic.stopped).toHaveBeenCalledOnce();
  expect(mic.close).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
});

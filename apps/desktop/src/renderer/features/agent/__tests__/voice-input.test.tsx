import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { SpeechRecognitionSummarySchema, type VoiceInput } from '@linetest/contracts';
import { VoiceButton, VoiceStatus } from '../composer/VoiceInput';
import { useVoiceInput } from '../composer/useVoiceInput';

vi.mock('react', { spy: true });
afterEach(() => {
  vi.mocked(React.useState).mockReset();
  vi.mocked(React.useLayoutEffect).mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mount(configured = true) {
  const close = vi.fn(async () => {});
  const stop = vi.fn();
  const node = {
    connect: vi.fn(),
    disconnect: vi.fn(),
    onaudioprocess: null as
      null | ((e: { inputBuffer: { getChannelData: () => Float32Array } }) => void),
  };
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop }] }));
  const recognizeVoice = vi
    .fn<(input: VoiceInput) => Promise<string>>()
    .mockResolvedValue('慢一点');
  const dispatch = vi.fn(async () => {});
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), { linetest: { recognizeVoice, dispatch } }),
  );
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal(
    'AudioContext',
    class {
      sampleRate = 16000;
      close = close;
      async resume() {}
      createMediaStreamSource() {
        return { connect: vi.fn(), disconnect: vi.fn() };
      }
      createScriptProcessor() {
        return node;
      }
    },
  );
  const freeze = vi.fn(() => ({ workId: 'work', frameIndex: 20 }));
  const append = vi.fn();
  type Voice = ReturnType<typeof useVoiceInput>;
  const captured = vi.fn<(voice: Voice) => void>();
  let state: Voice['state'] = { status: 'idle' };
  let cleanup: ReturnType<React.EffectCallback>;
  vi.mocked(React.useLayoutEffect).mockImplementationOnce((setup) => {
    cleanup = setup();
  });
  vi.mocked(React.useState).mockImplementationOnce(() => [
    state,
    (next) => {
      state = next as Voice['state'];
    },
  ]);
  function Probe() {
    const voice = useVoiceInput({
      workId: 'work',
      conversationId: 'conversation',
      recognition: SpeechRecognitionSummarySchema.parse({ driver: 'mcp', configured }),
      freeze,
      append,
    });
    captured(voice);
    return <VoiceButton voice={voice} disabled={false} />;
  }
  expect(renderToStaticMarkup(<Probe />)).toContain('按住说话');
  const voice = captured.mock.calls[0]?.[0];
  if (!voice) throw new Error('未挂载输入框');
  return {
    voice,
    stop,
    close,
    getUserMedia,
    append,
    freeze,
    dispatch,
    recognizeVoice,
    sample: () =>
      node.onaudioprocess?.({
        inputBuffer: { getChannelData: () => new Float32Array(16000).fill(0.25) },
      }),
    unmount: () => cleanup?.(),
    status: () => state,
    html: () =>
      renderToStaticMarkup(
        <MemoryRouter>
          <VoiceStatus voice={{ ...voice, state }} />
        </MemoryRouter>,
      ),
  };
}

it('未配置时只提供设置入口，不访问硬件也不暂停', async () => {
  const r = mount(false);
  await r.voice.start(1);
  expect(r.getUserMedia).not.toHaveBeenCalled();
  expect(r.freeze).not.toHaveBeenCalled();
  expect(r.html()).toContain('/settings/recognition');
});

it('显示电平和计时，无新采样也在 60 秒结束，仅填草稿', async () => {
  vi.useFakeTimers();
  const r = mount();
  await r.voice.start('keyboard');
  r.sample();
  expect(r.status()).toMatchObject({ status: 'recording', seconds: 1, level: 0.5 });
  expect(r.html()).toContain('麦克风电平');
  await vi.advanceTimersByTimeAsync(60000);
  r.voice.release('keyboard');
  expect(r.stop).toHaveBeenCalledOnce();
  expect(r.close).toHaveBeenCalledOnce();
  expect(r.append).toHaveBeenCalledExactlyOnceWith('慢一点', { workId: 'work', frameIndex: 20 });
  expect(r.html()).toContain('自动停止');
  expect(r.dispatch).not.toHaveBeenCalled();
});

it('松开时麦克风权限还未返回，迟到的音轨也会立即释放', async () => {
  const r = mount();
  let allow!: () => void;
  r.getUserMedia.mockReturnValueOnce(
    new Promise((resolve) => {
      allow = () => resolve({ getTracks: () => [{ stop: r.stop }] });
    }),
  );
  const starting = r.voice.start(1);
  await vi.waitFor(() => expect(r.getUserMedia).toHaveBeenCalledOnce());
  r.voice.release(1);
  allow();
  await starting;
  expect(r.stop).toHaveBeenCalledOnce();
  expect(r.close).toHaveBeenCalledOnce();
  expect(r.recognizeVoice).not.toHaveBeenCalled();
  expect(r.status()).toEqual({ status: 'idle' });
});

it('识别失败后同一录音只允许重试一次，不重新申请麦克风', async () => {
  const r = mount();
  r.recognizeVoice.mockRejectedValue(new Error('识别服务离线'));
  await r.voice.start(4);
  r.sample();
  r.voice.release(4);
  await vi.waitFor(() => expect(r.html()).toContain('重试识别'));
  expect(r.html()).toContain('识别服务离线');
  r.voice.retry();
  await vi.waitFor(() => expect(r.status()).toMatchObject({ status: 'failed', retry: false }));
  r.voice.retry();
  expect(r.recognizeVoice).toHaveBeenCalledTimes(2);
  expect(r.recognizeVoice.mock.calls[0]?.[0].bytes).toEqual(
    r.recognizeVoice.mock.calls[1]?.[0].bytes,
  );
  expect(r.getUserMedia).toHaveBeenCalledOnce();
  expect(r.append).not.toHaveBeenCalled();
});

it.each(['recording', 'recognizing'] as const)(
  '折叠或卸载时释放 %s，拒收迟到结果',
  async (phase) => {
    const r = mount();
    await r.voice.start(1);
    r.sample();
    if (phase === 'recognizing') r.voice.release(1);
    r.unmount();
    await Promise.resolve();
    expect(r.stop).toHaveBeenCalledOnce();
    expect(r.close).toHaveBeenCalledOnce();
    expect(r.append).not.toHaveBeenCalled();
    if (phase === 'recognizing')
      expect(r.dispatch).toHaveBeenCalledWith({
        type: 'cancel_voice_input',
        requestId: r.recognizeVoice.mock.calls[0]?.[0].requestId,
      });
    else expect(r.recognizeVoice).not.toHaveBeenCalled();
  },
);

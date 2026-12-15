import { expect, it, vi } from 'vitest';
import * as React from 'react';
import { VoiceRecorderButton } from '../components/VoiceRecorderButton';
import * as wavRecorder from '../../../shared/media/wav-recorder';
import { renderActions, resourceProps } from './resource-fixture';

vi.mock('react/jsx-dev-runtime', { spy: true });
vi.mock('react', { spy: true });

it.each(['collapse', 'limit'] as const)('录音 %s 时释放麦克风，容量上限自动提交', async (event) => {
  const props = resourceProps();
  props.send.mockResolvedValue(true);
  const stopped = vi.fn();
  const closed = vi.fn(async () => {});
  const stream = { getTracks: () => [{ stop: stopped }] };
  const source = { connect: vi.fn(), disconnect: vi.fn() };
  const processor = {
    onaudioprocess: null as
      ((ev: { inputBuffer: { getChannelData: () => Float32Array } }) => void) | null,
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => stream } });
  vi.stubGlobal(
    'AudioContext',
    class {
      sampleRate = 48_000;
      destination = {};
      close = closed;
      async resume() {}
      createMediaStreamSource() {
        return source;
      }
      createScriptProcessor() {
        return processor;
      }
    },
  );
  const effects: { setup: React.EffectCallback; deps?: React.DependencyList | undefined }[] = [];
  const layout = vi.mocked(React.useLayoutEffect).mockImplementation((setup, deps) => {
    effects.push({ setup, deps });
  });
  const encode = vi
    .spyOn(wavRecorder, 'encodeFloat32MonoToWav')
    .mockReturnValue(new Uint8Array(44));
  const render = (drawerVisible: boolean) =>
    renderActions(
      <VoiceRecorderButton
        send={props.send}
        tick={props.tick}
        selectedVoiceClipId={undefined}
        disabled={!drawerVisible}
        startBlocked={false}
      />,
    );
  try {
    const visible = render(true);
    const release = effects
      .filter(({ deps }) => deps?.length === 1 && deps[0] === false)
      .map(({ setup }) => setup())
      .find((cleanup) => typeof cleanup === 'function');
    visible.click('录制口播');
    await vi.waitFor(() => expect(processor.onaudioprocess).toBeTypeOf('function'));
    const feed = processor.onaudioprocess;
    const samples = new Float32Array(4097);
    const batch = { inputBuffer: { getChannelData: () => samples } };
    if (event === 'collapse') {
      effects.length = 0;
      const hidden = render(false);
      expect(() => hidden.click('录制口播')).toThrow('无法点击');
      expect(effects.some(({ deps }) => deps?.length === 1 && deps[0] === true)).toBe(true);
      expect(release).toBeTypeOf('function');
      release?.();
      feed?.(batch);
      expect(props.send).not.toHaveBeenCalled();
    } else {
      const limit = 48 * 1024 * 1024;
      for (let bytes = 0; bytes <= limit; bytes += samples.length * 2) feed?.(batch);
      expect(encode).toHaveBeenCalledOnce();
      const chunks = encode.mock.calls[0]?.[0] as readonly Float32Array[];
      expect(chunks.reduce((total, chunk) => total + chunk.length * 2, 0)).toBe(limit);
      expect(props.send).toHaveBeenCalledExactlyOnceWith({
        type: 'save_recorded_voice',
        wavBase64: expect.any(String),
        startTick: props.tick,
        autoAlign: true,
      });
    }
    expect(processor.onaudioprocess).toBeNull();
    expect(stopped).toHaveBeenCalledOnce();
    expect(closed).toHaveBeenCalledOnce();
  } finally {
    encode.mockRestore();
    layout.mockRestore();
    vi.unstubAllGlobals();
  }
});

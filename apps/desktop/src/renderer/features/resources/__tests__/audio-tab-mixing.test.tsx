import {
  BGM_PRESET_CATALOG,
  ClipSchema,
  DesktopRequestSchema,
  type AssetRecord,
} from '@linetest/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import {
  AssetCache,
  AssetReaderContext,
  AudioPreviewBridge,
  AudioPreviewBridgeContext,
} from '../../../shared/state';
import * as ui from '../../../shared/ui';
import { AudioTab } from '../AudioTab';
import { useAudioPreview } from '../useAudioPreview';
import { renderActions, resourceProps } from './resource-fixture';

const asset = {
  id: 'bed',
  kind: 'audio',
  sha256: 'a'.repeat(64),
  location: { kind: 'archived', path: 'assets/bed.wav' },
  licenseStatus: 'owned',
  durationTicks: 75000,
} satisfies AssetRecord;

function deferred<Value>() {
  let resolve: (value: Value) => void = () => {
    throw Error('尚未创建测试请求');
  };
  const promise = new Promise<Value>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

function audioClip() {
  return ClipSchema.parse({
    id: 'bed-clip',
    title: '背景音',
    activeTakeId: 'bed-take',
    range: { startTick: 1000, endTick: 76000 },
    takes: [
      {
        id: 'bed-take',
        label: '背景音',
        payload: {
          kind: 'media',
          stream: 'audio',
          assetId: asset.id,
          playback: { mode: 'play', speed: 1.5, reverse: true, loop: false },
        },
      },
    ],
  });
}

it('展示四款循环底乐和独立试听入口，底乐插入始终请求循环铺至结尾', () => {
  const props = resourceProps();
  const cache = new AssetCache(vi.fn());
  const bridge = new AudioPreviewBridge({ previewAudioPreset: vi.fn() });
  const view = { ...props.view, work: { ...props.view.work, assets: [asset] } };
  const { html, click } = renderActions(
    <AssetReaderContext.Provider value={cache}>
      <AudioPreviewBridgeContext.Provider value={bridge}>
        <AudioTab {...props} view={view} />
      </AudioPreviewBridgeContext.Provider>
    </AssetReaderContext.Provider>,
  );
  expect(html).toContain('内置氛围底乐');
  expect(html.match(/16 秒循环/g)).toHaveLength(4);
  expect(html).toMatch(/<button (?![^>]*disabled)[^>]*aria-label="试听：bed.wav"/);
  expect(html).toContain('aria-label="试听：弹出气泡"');
  for (const preset of BGM_PRESET_CATALOG) {
    expect(html).toContain('data-bgm-id="' + preset.id + '"');
    expect(html).toMatch(
      new RegExp('<button (?![^>]*disabled)[^>]*aria-label="试听：' + preset.label + '"'),
    );
    click('插入底乐：' + preset.label);
    expect(DesktopRequestSchema.parse(props.send.mock.lastCall?.[0])).toEqual({
      type: 'insert_bgm_preset',
      presetId: preset.id,
      loopToEnd: true,
      trackId: 'audio',
    });
  }
});

it('调整片段首个增益与淡入淡出，循环切换保留媒体播放参数', () => {
  const props = resourceProps();
  const clip = audioClip();
  clip.effects.push({
    kind: 'gain',
    id: 'existing',
    range: { startTick: 0, endTick: 75000 },
    gainDb: 3,
    fadeInTicks: 6000,
  });
  const sliders = vi.spyOn(ui, 'Slider');
  const toggles = vi.spyOn(ui, 'Switch');
  try {
    const html = renderToStaticMarkup(<AudioTab {...props} clip={clip} />);
    expect(html).toContain('+3 dB');
    expect(html).toContain('0.1 秒');
    expect(html).toContain('aria-label="循环铺满"');
    expect(
      sliders.mock.calls.map(([slider]) => [
        slider['aria-label'],
        slider.min,
        slider.max,
        slider.step,
        slider.value,
      ]),
    ).toEqual([
      ['片段音量', -24, 12, 0.5, 3],
      ['淡入时长', 0, 1.25, 0.1, 0.1],
      ['淡出时长', 0, 1.25, 0.1, 0],
      ['压低深度', -24, 0, 1, -10],
    ]);
    sliders.mock.calls.find(([slider]) => slider['aria-label'] === '淡出时长')?.[0].onChange(5);
    expect(DesktopRequestSchema.parse(props.send.mock.lastCall?.[0])).toMatchObject({
      type: 'command',
      command: {
        type: 'update_effect',
        clipId: clip.id,
        effect: { id: 'existing', gainDb: 3, fadeInTicks: 6000, fadeOutTicks: 75000 },
      },
    });
    toggles.mock.calls.find(([toggle]) => toggle['aria-label'] === '循环铺满')?.[0].onChange(true);
    expect(DesktopRequestSchema.parse(props.send.mock.lastCall?.[0])).toEqual({
      type: 'command',
      command: {
        type: 'set_media_playback',
        clipId: clip.id,
        takeId: 'bed-take',
        playback: { mode: 'play', speed: 1.5, reverse: true, loop: true },
      },
    });
  } finally {
    sliders.mockRestore();
    toggles.mockRestore();
  }
});

it('首个增益创建尚未返回时，将后续滑动合并到同一个特效', async () => {
  const props = resourceProps();
  const first = deferred<boolean>();
  props.send.mockReturnValueOnce(first.promise).mockResolvedValue(true);
  const sliders = vi.spyOn(ui, 'Slider');
  try {
    renderToStaticMarkup(<AudioTab {...props} clip={audioClip()} />);
    const changeGain = sliders.mock.calls.find(
      ([slider]) => slider['aria-label'] === '片段音量',
    )?.[0].onChange;
    changeGain?.(1);
    changeGain?.(2);
    changeGain?.(3);
    expect(props.send).toHaveBeenCalledTimes(1);
    const added = DesktopRequestSchema.parse(props.send.mock.lastCall?.[0]);
    if (added.type !== 'command' || added.command.type !== 'add_effect') throw Error('未创建增益');

    first.resolve(true);
    await first.promise;
    expect(DesktopRequestSchema.parse(props.send.mock.lastCall?.[0])).toMatchObject({
      type: 'command',
      command: { type: 'update_effect', effect: { id: added.command.effect.id, gainDb: 3 } },
    });
    expect(props.send).toHaveBeenCalledTimes(2);
  } finally {
    sliders.mockRestore();
  }
});

it('旧作品默认启用 -10 dB 闪避，切换后提交完整设置', () => {
  const props = resourceProps();
  const toggles = vi.spyOn(ui, 'Switch');
  try {
    const html = renderToStaticMarkup(<AudioTab {...props} />);
    expect(html).toContain('aria-label="人声自动压低背景乐" aria-checked="true"');
    expect(html).toContain('aria-label="压低深度"');
    expect(html).toContain('-10 dB');
    toggles.mock.calls
      .find(([toggle]) => toggle['aria-label'] === '人声自动压低背景乐')?.[0]
      .onChange(false);
    expect(DesktopRequestSchema.parse(props.send.mock.lastCall?.[0])).toEqual({
      type: 'command',
      command: { type: 'set_audio_mix', audioMix: { duckingEnabled: false, duckingGainDb: -10 } },
    });
    const view = {
      ...props.view,
      work: { ...props.view.work, audioMix: { duckingEnabled: false, duckingGainDb: -6 } },
    };
    const updated = renderToStaticMarkup(<AudioTab {...props} view={view} />);
    expect(updated).toContain('aria-label="人声自动压低背景乐" aria-checked="false"');
    expect(updated).toContain('-6 dB');
  } finally {
    toggles.mockRestore();
  }
});

it('取消或切换 WAV 试听时，迟到的音频只解码而不启动音源', async () => {
  const first = deferred<{ mimeType: 'audio/wav'; bytes: Uint8Array }>();
  const second = deferred<{ mimeType: 'audio/wav'; bytes: Uint8Array }>();
  const bridgeApi = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const source = {
    buffer: null,
    onended: null,
    connect: vi.fn(),
    disconnect: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
  };
  const audioContext = {
    state: 'running',
    decodeAudioData: vi.fn().mockResolvedValue({}),
    createBufferSource: vi.fn().mockReturnValue(source),
    destination: {},
  };
  const makeAudioContext = vi.fn(function () {
    return audioContext;
  });
  vi.stubGlobal('AudioContext', makeAudioContext);
  const bridge = new AudioPreviewBridge({ previewAudioPreset: bridgeApi });
  let preview: ReturnType<typeof useAudioPreview> | undefined;
  function PreviewHarness() {
    preview = useAudioPreview();
    return null;
  }
  try {
    renderToStaticMarkup(
      <AudioPreviewBridgeContext.Provider value={bridge}>
        <PreviewHarness />
      </AudioPreviewBridgeContext.Provider>,
    );
    if (!preview) throw Error('未加载试听');
    const older = preview.togglePreset('sfx', 'pop');
    const newer = preview.togglePreset('bgm', 'cosmic_pad');
    const wav = { mimeType: 'audio/wav', bytes: new Uint8Array([1, 2, 3]) } as const;
    second.resolve(wav);
    await newer;
    first.resolve(wav);
    await older;
    expect(makeAudioContext).toHaveBeenCalledTimes(1);
    expect(bridgeApi.mock.calls).toEqual([
      ['sfx', 'pop'],
      ['bgm', 'cosmic_pad'],
    ]);
    expect(audioContext.decodeAudioData).toHaveBeenCalledWith(wav.bytes.buffer);
    expect(source.start).toHaveBeenCalledTimes(1);
    await preview.togglePreset('bgm', 'cosmic_pad');
    expect(source.stop).toHaveBeenCalledTimes(1);
    expect(source.disconnect).toHaveBeenCalledTimes(1);
    expect(bridgeApi).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

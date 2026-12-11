import {
  BGM_PRESET_CATALOG,
  ClipSchema,
  DesktopRequestSchema,
  SFX_PRESET_CATALOG,
  type AssetRecord,
} from '@linetest/contracts';
import * as React from 'react';
import { jsxDEV } from 'react/jsx-dev-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { peekActiveTimelineDrag } from '../../../shared/model';
import { AudioPreviewBridge, AudioPreviewBridgeContext } from '../../../shared/state';
import * as ui from '../../../shared/ui';
import { AudioTab } from '../AudioTab';
import * as audioPreview from '../useAudioPreview';
import { renderActions, resourceProps } from './resource-fixture';

vi.mock('react', { spy: true });
vi.mock('react/jsx-dev-runtime', { spy: true });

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

it('四个音频分段只显示当前内容，支持筛选、试听、导入、插入和拖拽', () => {
  const props = resourceProps();
  const voice = {
    ...asset,
    id: 'voice-asset',
    location: { kind: 'archived', path: 'assets/tts-voice.wav' },
  } satisfies AssetRecord;
  const view = { ...props.view, work: { ...props.view.work, assets: [asset, voice] } };
  const preview = {
    canPreviewAsset: true,
    canPreviewPreset: true,
    playingKey: null as string | null,
    loadingKey: null,
    error: null,
    stop: vi.fn(),
    toggleAsset: vi.fn().mockResolvedValue(undefined),
    togglePreset: vi.fn().mockResolvedValue(undefined),
  };
  const hook = vi.spyOn(audioPreview, 'useAudioPreview').mockImplementation(() => preview);
  const segments = vi.spyOn(ui, 'SegmentedControl');
  const buttons = vi.spyOn(ui, 'Button');
  let section: unknown = 'assets';
  let category: unknown = 'music';
  function draw() {
    const state = vi.mocked(React.useState);
    state.mockImplementationOnce(() => [section, (next: unknown) => (section = next)]);
    state.mockImplementationOnce(() => [category, (next: unknown) => (category = next)]);
    segments.mockClear();
    buttons.mockClear();
    vi.mocked(jsxDEV).mockClear();
    return renderToStaticMarkup(<AudioTab {...props} view={view} />);
  }
  function click(label: string) {
    const button = buttons.mock.calls.find(([props]) => props['aria-label'] === label)?.[0];
    if (!button?.onClick || button.disabled) throw Error('无法点击：' + label);
    Reflect.apply(button.onClick, undefined, [{ stopPropagation: vi.fn() }]);
  }
  function drag(kind: 'asset' | 'effect') {
    const draggables = vi
      .mocked(jsxDEV)
      .mock.results.flatMap(({ value }) =>
        React.isValidElement<React.ComponentProps<'div'>>(value) &&
        value.type === 'div' &&
        value.props.draggable
          ? [value.props]
          : [],
      );
    const controls = draggables.at(kind === 'asset' ? 0 : -1);
    if (!controls?.onDragStart || !controls.onDragEnd) throw Error('无法拖拽：' + kind);
    const dataTransfer = { setData: vi.fn() };
    Reflect.apply(controls.onDragStart, undefined, [{ dataTransfer }]);
    try {
      expect(dataTransfer.setData).toHaveBeenCalledWith('text/plain', kind);
      return peekActiveTimelineDrag();
    } finally {
      Reflect.apply(controls.onDragEnd, undefined, []);
      expect(peekActiveTimelineDrag()).toBeUndefined();
    }
  }
  function choose(label: string, value: string) {
    const control = segments.mock.calls.find(([control]) => control.label === label)?.[0];
    expect(control?.options.map((option) => option.value)).toContain(value);
    control?.onChange(value);
  }
  function show(label: string) {
    const html = draw();
    const panelTags = html.match(/<section aria-label="[^"]+"[^>]*>/g);
    for (const name of ['音频素材', '氛围底乐', '微音效', '混音']) {
      const panel = panelTags?.find((entry) => entry.includes('aria-label="' + name + '"'));
      expect(panel).toBe(
        name === label
          ? '<section aria-label="' + name + '">'
          : '<section aria-label="' + name + '" hidden="">',
      );
    }
    return html;
  }

  try {
    const initial = show('音频素材');
    expect(initial).toContain('bed.wav');
    expect(initial).not.toContain('tts-voice.wav');
    click('试听：bed.wav');
    expect(preview.toggleAsset).toHaveBeenLastCalledWith(asset);
    expect(drag('asset')).toEqual({
      kind: 'asset',
      assetId: asset.id,
      title: 'bed.wav',
      preferredTrackKind: 'audio',
      durationTicks: 75000,
    });
    click('插入时间轴：bed.wav');
    expect(DesktopRequestSchema.parse(props.send.mock.lastCall?.[0])).toMatchObject({
      type: 'command',
      command: { type: 'add_clip', trackId: 'audio' },
    });

    choose('筛选音频类别', 'voice');
    expect(draw()).toContain('tts-voice.wav');
    click('试听：tts-voice.wav');
    expect(preview.toggleAsset).toHaveBeenLastCalledWith(voice);

    choose('音频分段', 'bgm');
    const bgm = show('氛围底乐');
    expect(bgm.match(/16s 循环/g)).toHaveLength(BGM_PRESET_CATALOG.length);
    expect(bgm.match(/铺满全片/g)).toHaveLength(BGM_PRESET_CATALOG.length);
    for (const preset of BGM_PRESET_CATALOG) {
      expect(bgm).toContain(preset.description);
      click('试听：' + preset.label);
      expect(preview.togglePreset).toHaveBeenLastCalledWith('bgm', preset.id);
      click('插入底乐：' + preset.label);
      expect(DesktopRequestSchema.parse(props.send.mock.lastCall?.[0])).toEqual({
        type: 'insert_bgm_preset',
        presetId: preset.id,
        loopToEnd: true,
        trackId: 'audio',
      });
    }

    choose('音频分段', 'sfx');
    expect(show('微音效').match(/data-sfx-id=/g)).toHaveLength(8);
    for (const preset of SFX_PRESET_CATALOG) {
      click('试听：' + preset.label);
      expect(preview.togglePreset).toHaveBeenLastCalledWith('sfx', preset.id);
      click(preset.label);
      expect(DesktopRequestSchema.parse(props.send.mock.lastCall?.[0])).toEqual({
        type: 'insert_sfx',
        sfxId: preset.id,
        startTick: props.tick,
        trackId: 'audio',
      });
    }
    preview.playingKey = 'sfx:pop';
    draw();
    click('停止试听：弹出气泡');
    expect(preview.togglePreset).toHaveBeenLastCalledWith('sfx', 'pop');

    choose('音频分段', 'mix');
    const mix = show('混音');
    expect(mix).toContain('选中时间轴片段');
    expect(mix).toContain('data-kind="gain"');
    expect(drag('effect')).toEqual({ kind: 'effect', effectKind: 'gain' });

    choose('音频分段', 'assets');
    expect(show('音频素材')).toContain('tts-voice.wav');
    expect(preview.stop).toHaveBeenCalledTimes(5);
    renderActions(<AudioTab {...props} view={view} />).click('导入音频');
    expect(props.send).toHaveBeenLastCalledWith({ type: 'import_asset', insertAtTick: props.tick });
  } finally {
    hook.mockRestore();
    segments.mockRestore();
    buttons.mockRestore();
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
  const sliders = vi.spyOn(ui, 'Slider');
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
    sliders.mock.lastCall?.[0].onChange(-24);
    expect(DesktopRequestSchema.parse(props.send.mock.lastCall?.[0])).toEqual({
      type: 'command',
      command: { type: 'set_audio_mix', audioMix: { duckingEnabled: false, duckingGainDb: -24 } },
    });
  } finally {
    toggles.mockRestore();
    sliders.mockRestore();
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
  let preview: ReturnType<typeof audioPreview.useAudioPreview> | undefined;
  function PreviewHarness() {
    preview = audioPreview.useAudioPreview();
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

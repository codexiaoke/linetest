import { BGM_PRESET_CATALOG, SFX_PRESET_CATALOG, type AssetRecord } from '@linetest/contracts';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { AudioPreviewBridge, AudioPreviewBridgeContext } from '../../../shared/state';
import * as ui from '../../../shared/ui';
import { AudioTab } from '../tabs/AudioTab';
import * as audioPreview from '../model/useAudioPreview';
import { renderActions, resourceProps } from './resource-fixture';

vi.mock('react', { spy: true });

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

it('三个音频分段只显示当前内容，支持筛选、试听和导入', () => {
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
    return renderToStaticMarkup(<AudioTab {...props} view={view} />);
  }
  function click(label: string) {
    const button = buttons.mock.calls.find(([props]) => props['aria-label'] === label)?.[0];
    if (!button?.onClick || button.disabled) throw Error('无法点击：' + label);
    Reflect.apply(button.onClick, undefined, [{ stopPropagation: vi.fn() }]);
  }
  function choose(label: string, value: string) {
    const control = segments.mock.calls.find(([control]) => control.label === label)?.[0];
    expect(control?.options.map((option) => option.value)).toContain(value);
    control?.onChange(value);
  }
  function show(label: string) {
    const html = draw();
    const panelTags = html.match(/<section aria-label="[^"]+"[^>]*>/g);
    for (const name of ['音频素材', '氛围底乐', '内置音效']) {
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
    expect(initial).toContain('draggable="true"');
    expect(initial).not.toMatch(/插入时间轴|混音/);
    choose('筛选音频类别', 'voice');
    expect(draw()).toContain('tts-voice.wav');
    click('试听：tts-voice.wav');
    expect(preview.toggleAsset).toHaveBeenLastCalledWith(voice);

    choose('音频分段', 'bgm');
    const bgm = show('氛围底乐');
    expect(bgm.match(/16s 循环/g)).toHaveLength(BGM_PRESET_CATALOG.length);
    expect(bgm).not.toContain('铺满全片');
    for (const preset of BGM_PRESET_CATALOG) {
      expect(bgm).toContain(preset.description);
      click('试听：' + preset.label);
      expect(preview.togglePreset).toHaveBeenLastCalledWith('bgm', preset.id);
    }

    choose('音频分段', 'sfx');
    expect(show('内置音效').match(/data-sfx-id=/g)).toHaveLength(SFX_PRESET_CATALOG.length);
    for (const preset of SFX_PRESET_CATALOG) {
      click('试听：' + preset.label);
      expect(preview.togglePreset).toHaveBeenLastCalledWith('sfx', preset.id);
    }
    preview.playingKey = 'sfx:pop';
    draw();
    click('停止试听：弹出气泡');
    expect(preview.togglePreset).toHaveBeenLastCalledWith('sfx', 'pop');

    choose('音频分段', 'assets');
    expect(show('音频素材')).toContain('tts-voice.wav');
    expect(preview.stop).toHaveBeenCalledTimes(4);
    renderActions(<AudioTab {...props} view={view} />).click('导入音频');
    expect(props.send).toHaveBeenCalledExactlyOnceWith({ type: 'import_asset' });
  } finally {
    hook.mockRestore();
    segments.mockRestore();
    buttons.mockRestore();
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

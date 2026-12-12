import { expect, it, vi } from 'vitest';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ClipSchema, SpeechProfileSummarySchema } from '@linetest/contracts';
import * as ui from '../../../shared/ui';
import { PronunciationDialog } from '../PronunciationDialog';
import { ScriptTab } from '../ScriptTab';
import * as wavRecorder from '../../../shared/media/wav-recorder';
import { useNarrationTasks, type NarrationOptions } from '../useNarrationTasks';
import { renderActions, resourceProps } from './resource-fixture';

vi.mock('react/jsx-dev-runtime', { spy: true });
vi.mock('react', { spy: true });

const profile = SpeechProfileSummarySchema.parse({
  id: 'voice',
  driver: 'system_say',
  name: '中文讲解',
  enabled: true,
  configured: true,
  hasSecret: false,
  supportsTimestamps: false,
});

it('字幕抽屉首行仅有三个快捷操作，设置默认收起并显示实时摘要', () => {
  const select = vi.spyOn(ui, 'Select');
  try {
    const html = renderToStaticMarkup(
      <ScriptTab
        {...resourceProps()}
        speechProfiles={[profile, { ...profile, id: 'disabled', enabled: false }]}
        activeSpeechProfileId={profile.id}
        tasks={{ progress: undefined, generate: vi.fn() }}
      />,
    );
    const toolbar = html.match(/<div[^>]*aria-label="字幕快捷操作"[^>]*>(.*?)<\/div>/)?.[1];
    expect(toolbar?.match(/<button\b/g)).toHaveLength(3);
    for (const action of ['新建字幕', '全部配音', '录制口播']) expect(toolbar).toContain(action);
    const summary = html.match(
      /<button[^>]*aria-expanded="false"[^>]*>.*?配音与字幕设置.*?<\/button>/,
    )?.[0];
    expect(summary).toContain('aria-controls=');
    expect(html).toMatch(/<div id="[^"]+" hidden=""><div[^>]*><section aria-label="配音参数"/);
    for (const text of ['配音与字幕设置', '中文讲解', '1.0×', '经典底条', '词典 0 条'])
      expect(summary).toContain(text);
    for (const expected of [
      '语音配置档',
      '默认配置 · 中文讲解',
      '旁白变长排时策略',
      '顺延后续',
      '配音语速',
      '1.0×',
      '保留上一版候选',
      '读音词典 (N)',
      '字幕样式与工具',
      '静音自动排时',
      '双语导出',
      '导出字幕',
    ])
      expect(html).toContain(expected);
    const props = select.mock.calls.map(([field]) => field);
    expect(props.find((field) => field['aria-label'] === '语音配置档')?.options).toEqual([
      { value: '', label: '默认配置 · 中文讲解' },
      { value: profile.id, label: profile.name },
    ]);
    expect(
      props.find((field) => field['aria-label'] === '旁白变长排时策略')?.options,
    ).toContainEqual({ value: 'compress_gaps', label: '压缩句间空白' });
  } finally {
    select.mockRestore();
  }
});

it('逐句任务将选定参数传给每句，支持完整参数和默认调用', async () => {
  const { send } = resourceProps();
  send.mockResolvedValue(true);
  const options = {
    profileId: 'voice',
    speed: 1.25,
    retimeStrategy: 'compress_gaps',
    keepPreviousTake: true,
  } satisfies NarrationOptions;
  const jobs: Promise<void>[] = [];
  function TaskEntry() {
    const { generate } = useNarrationTasks(send, true);
    return (
      <>
        <ui.Button onClick={() => jobs.push(generate(['one', 'two'], options))}>
          带参数配音
        </ui.Button>
        <ui.Button onClick={() => jobs.push(generate(['three']))}>默认配音</ui.Button>
      </>
    );
  }
  const { click } = renderActions(<TaskEntry />);
  click('带参数配音');
  await jobs[0];
  click('默认配音');
  await jobs[1];
  expect(send.mock.calls.map(([request]) => request)).toEqual([
    { type: 'generate_tts', clipId: 'one', ...options },
    { type: 'generate_tts', clipId: 'two', ...options },
    { type: 'generate_tts', clipId: 'three' },
  ]);
});

function pendingScriptProps() {
  const fixture = resourceProps();
  const { view } = fixture;
  const track = view.work.tracks.find(({ kind }) => kind === 'voice');
  if (!track) throw Error('缺少人声轨');
  const clip = ClipSchema.parse({
    id: 'pending',
    title: '一句',
    activeTakeId: 'voice',
    range: { startTick: 0, endTick: 60_000 },
    takes: [
      { id: 'voice', label: '字幕', payload: { kind: 'narration', text: '一句', words: [] } },
    ],
  });
  const timing = {
    clipId: clip.id,
    trackId: track.id,
    range: clip.range,
    startFrame: 0,
    endFrame: 24,
  };
  return {
    ...fixture,
    view: {
      ...view,
      work: {
        ...view.work,
        tracks: view.work.tracks.map((entry) =>
          entry === track ? { ...track, clips: [...track.clips, clip] } : entry,
        ),
      },
      timeline: { ...view.timeline, clips: [...view.timeline.clips, timing] },
    },
  };
}

it('单句和全部配音默认发送顺延策略，MCP 仅经配置档列选且显示服务端决定语速', () => {
  const props = pendingScriptProps();
  const generate = vi.fn();
  const selects = vi.spyOn(ui, 'Select');
  try {
    const actions = renderActions(
      <ScriptTab
        {...props}
        tasks={{ progress: undefined, generate }}
        speechProfiles={[
          {
            ...profile,
            id: 'migrated-mcp-speech',
            name: '本地克隆语音 (MCP)',
            driver: 'mcp_speech',
          },
          {
            ...profile,
            id: 'unconfigured-mcp',
            name: '未配命令',
            driver: 'mcp_speech',
            configured: false,
          },
          { ...profile, id: 'disabled-mcp', name: '已停用', driver: 'mcp_speech', enabled: false },
        ]}
        activeSpeechProfileId="migrated-mcp-speech"
      />,
    );
    expect(actions.html).toContain('语速由本地 MCP 服务决定');
    const profileOptions = selects.mock.calls
      .map(([field]) => field)
      .find((field) => field['aria-label'] === '语音配置档')?.options;
    expect(profileOptions).toEqual([
      { value: '', label: '默认配置 · 本地克隆语音 (MCP)' },
      { value: 'migrated-mcp-speech', label: '本地克隆语音 (MCP)' },
    ]);
    actions.click('全部配音');
    actions.click('生成配音');
    expect(generate.mock.calls).toEqual([
      [['pending'], { retimeStrategy: 'ripple' }],
      [['pending'], { retimeStrategy: 'ripple' }],
    ]);
  } finally {
    selects.mockRestore();
  }
});

it('设置项更新摘要并对单句和全部配音传入同一组选项', () => {
  const props = pendingScriptProps();
  const alternative = { ...profile, id: 'voice-2', name: '叙事旁白', speed: 1.15 };
  const generate = vi.fn();
  const selects = vi.spyOn(ui, 'Select');
  const sliders = vi.spyOn(ui, 'Slider');
  const switches = vi.spyOn(ui, 'Switch');
  const openDictionary = vi.fn();
  let options: NarrationOptions = { retimeStrategy: 'ripple' };
  function draw() {
    const state = vi.mocked(React.useState);
    state.mockImplementationOnce(() => [
      options,
      (update: unknown) => {
        if (typeof update !== 'function') throw Error('配音选项应基于上一版更新');
        options = (update as (previous: NarrationOptions) => NarrationOptions)(options);
      },
    ]);
    state.mockImplementationOnce(() => [false, openDictionary]);
    return renderActions(
      <ScriptTab
        {...props}
        speechProfiles={[profile, alternative]}
        activeSpeechProfileId={profile.id}
        tasks={{ progress: undefined, generate }}
      />,
    );
  }
  try {
    draw().click('读音词典 (N)');
    expect(openDictionary).toHaveBeenCalledWith(true);
    selects.mock.calls
      .find(([field]) => field['aria-label'] === '语音配置档')?.[0]
      .onChange?.(alternative.id);
    selects.mock.calls
      .find(([field]) => field['aria-label'] === '旁白变长排时策略')?.[0]
      .onChange?.('compress_gaps');
    const slider = sliders.mock.lastCall?.[0];
    expect(slider).toMatchObject({ 'aria-label': '配音语速', min: 0.5, max: 2, value: 1 });
    slider?.onChange(1.25);
    switches.mock.lastCall?.[0].onChange(true);

    const actions = draw();
    const summary = actions.html.match(
      /<button[^>]*aria-expanded="false"[^>]*>.*?配音与字幕设置.*?<\/button>/,
    )?.[0];
    expect(summary).toContain('叙事旁白');
    expect(summary).toContain('1.25×');
    actions.click('全部配音');
    actions.click('生成配音');
    const chosen = {
      profileId: alternative.id,
      speed: 1.25,
      retimeStrategy: 'compress_gaps',
      keepPreviousTake: true,
    };
    expect(generate.mock.calls).toEqual([
      [['pending'], chosen],
      [['pending'], chosen],
    ]);
  } finally {
    selects.mockRestore();
    sliders.mockRestore();
    switches.mockRestore();
  }
});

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
      <ScriptTab
        {...props}
        drawerVisible={drawerVisible}
        tasks={{ progress: undefined, generate: vi.fn() }}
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

it('词典显示已有规则、大小写状态和空态，并通过作品命令保存', async () => {
  const { send } = resourceProps();
  send.mockResolvedValue(true);
  const close = vi.fn();
  const rules = [{ id: 'redis', term: 'Redis', reading: '瑞迪斯', caseSensitive: true }];
  const existing = renderActions(<PronunciationDialog rules={rules} send={send} close={close} />);
  expect(existing.html).toContain('读音词典');
  expect(existing.html).toContain('value="Redis"');
  expect(existing.html).toContain('value="瑞迪斯"');
  expect(existing.html).toContain('aria-checked="true"');
  expect(existing.html).toContain('新增规则');
  expect(existing.html).toContain('删除规则 1');
  await existing.submit('读音词典规则');
  expect(send).toHaveBeenCalledWith({
    type: 'command',
    command: { type: 'set_pronunciation_dict', rules },
  });
  expect(close).toHaveBeenCalledOnce();
  const empty = renderToStaticMarkup(<PronunciationDialog rules={[]} send={send} close={close} />);
  expect(empty).toContain('暂无读音规则');
});

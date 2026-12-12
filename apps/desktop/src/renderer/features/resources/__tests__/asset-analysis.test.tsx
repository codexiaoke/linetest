import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  DesktopRequestSchema,
  type AssetAnalysisStatus,
  type AssetRecord,
  type AssetUnderstandingDetail,
  type TalkingHeadPreview,
} from '@linetest/contracts';
import { DirectorComposerContext } from '../../../shared/model';
import { AssetsTab } from '../AssetsTab';
import { NotesTab } from '../NotesTab';
import { TalkingHeadPreviewContext } from '../../../shared/state';
import * as ui from '../../../shared/ui';
import { TalkingHeadEditor } from '../TalkingHeadEditor';
import { AssetAnalysisBadge, AssetAnalysisDetail } from '../AssetAnalysis';
import { TranscriptSearch } from '../TranscriptSearch';
import { AudioTab } from '../AudioTab';
import * as understanding from '../useAssetUnderstanding';
import { renderActions, resourceProps } from './resource-fixture';

vi.mock('react', { spy: true });
afterEach(() => vi.restoreAllMocks());

const video: AssetRecord = {
  id: 'video',
  kind: 'video',
  sha256: 'a'.repeat(64),
  location: { kind: 'external', path: '/synthetic/采访.webm' },
  licenseStatus: 'owned',
};
const audio: AssetRecord = {
  ...video,
  id: 'audio',
  kind: 'audio',
  location: { kind: 'external', path: '/synthetic/采访.wav' },
};
const done: AssetAnalysisStatus = {
  status: 'done',
  progress: 1,
  shotCount: 2,
  segmentCount: 1,
  transcriptStatus: 'done',
};
const line = { startTick: 60000, endTick: 156000, text: 'Ｓtraße， ΟΣ！' };
const detail: AssetUnderstandingDetail = {
  shots: [
    { index: 0, startTick: 0, endTick: 60000, score: 0, jpeg: new Uint8Array([1]) },
    { index: 1, startTick: 60000, endTick: 156000, score: 90, jpeg: null },
  ],
  transcript: { status: 'done', segments: [line] },
};

function badge(analysis: AssetAnalysisStatus | undefined, asset = video) {
  const { send } = resourceProps();
  return {
    ...renderActions(
      <AssetAnalysisBadge {...{ asset, analysis, send }} expanded={false} toggle={vi.fn()} />,
    ),
    send,
  };
}

it('排队与各分析阶段使用快照进度，无状态和跳过项保持空白', () => {
  expect(badge(undefined).html).toBe('');
  expect(badge({ ...done, status: 'skipped' }).html).toBe('');
  expect(badge({ ...done, status: 'queued' }).html).toContain('排队分析');
  for (const [stage, name] of [
    ['shots', '镜头'],
    ['keyframes', '关键帧'],
    ['audio', '音频'],
    ['transcript', '转写'],
  ] as const) {
    const { html } = badge({ ...done, status: 'running', stage, progress: 0.4 });
    expect(html).toContain('aria-valuenow="40"');
    expect(html).toContain('aria-label="' + name + '"');
  }
});

it.each([
  ['transcribing', '转写中'],
  ['done', '1 句'],
  ['no_audio', '无声音'],
  ['not_applicable', '仅音频统计'],
  ['not_configured', '未配置识别'],
  ['awaiting_consent', '待确认转写'],
  ['failed', '转写失败'],
] as const)('完成状态 %s 按素材类型显示数量', (transcriptStatus, label) => {
  expect(badge({ ...done, transcriptStatus }).html).toContain(
    (transcriptStatus === 'not_applicable' ? '' : '2 个镜头 · ') + label,
  );
  const { html } = badge({ ...done, transcriptStatus }, audio);
  expect(html).toContain(label);
  expect(html).not.toContain('个镜头');
});

it.each(['failed', 'unsupported'] as const)('分析 %s 保留原文并按登记 ID 重试', (status) => {
  const { html, click, send } = badge({ ...done, status, error: '该视频编码当前无法解码' });
  expect(html).toContain('该视频编码当前无法解码');
  click('重试');
  expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'retry_asset_analysis', assetId: video.id });
});

function expanded(
  transcript: AssetUnderstandingDetail['transcript'],
  transcriptStatus: AssetAnalysisStatus['transcriptStatus'] = transcript.status,
) {
  const props = resourceProps();
  const openRecognitionSettings = vi.fn();
  vi.spyOn(understanding, 'useAssetUnderstanding').mockReturnValue({
    detail: { shots: [], transcript },
  });
  const result = renderActions(
    <AssetAnalysisDetail
      {...props}
      asset={video}
      analysis={{ ...done, transcriptStatus }}
      openRecognitionSettings={openRecognitionSettings}
    />,
  );
  return { ...result, openRecognitionSettings, send: props.send };
}

it('展开云端待确认素材只显示去向，点击同意才发送音轨，未配置可跳到语音识别', () => {
  const consent = expanded({ status: 'awaiting_consent' });
  expect(consent.html).toContain('该素材的音轨将发送到你在『扩展能力』里配置的云端识别服务');
  expect(consent.send).not.toHaveBeenCalled();
  consent.click('发送音轨并识别');
  expect(consent.send).toHaveBeenCalledExactlyOnceWith({
    type: 'transcribe_asset',
    assetId: video.id,
  });
  const config = expanded({ status: 'not_configured' });
  expect(config.html).toContain('尚未配置语音识别');
  config.click('设置 → 语音识别');
  expect(config.openRecognitionSettings).toHaveBeenCalledOnce();
});

it('转写失败、无声音、录音及补转写状态各自展示原因，补转写仍显示旧句段', () => {
  const failed = expanded({ status: 'failed', error: '识别连接失败' });
  expect(failed.html).toContain('识别连接失败');
  failed.click('重试');
  expect(failed.send).toHaveBeenCalledExactlyOnceWith({
    type: 'retry_asset_analysis',
    assetId: video.id,
  });
  expect(expanded({ status: 'no_audio' }).html).toContain('无声音');
  expect(expanded({ status: 'not_applicable' }).html).toContain(
    '口播录音沿用原有对齐流程，不在此转写',
  );
  const { html } = expanded(detail.transcript, 'transcribing');
  expect(html).toContain('正在转写…');
  expect(html).toContain(line.text);
});

it.each([
  [video, 'main', 240000],
  [audio, 'audio', 90000],
] as const)('按句使用原片区间直接入轨，跳过已占用的播放头', (asset, trackId, startTick) => {
  const props = resourceProps();
  vi.spyOn(understanding, 'useAssetUnderstanding').mockReturnValue({
    detail: asset.kind === 'audio' ? { ...detail, shots: [] } : detail,
  });
  const { html, click } = renderActions(
    <AssetAnalysisDetail {...props} asset={asset} analysis={done} />,
  );
  if (asset.kind === 'video') {
    expect(html).toContain('alt="镜头 1"');
    expect(html).toContain('关键帧不可用');
    expect(html).toContain('00:01.000');
    click('重试');
    expect(props.send).toHaveBeenLastCalledWith({
      type: 'retry_asset_analysis',
      assetId: asset.id,
    });
  }
  expect(html).toContain(line.text);
  click('插入到时间轴');
  const req = DesktopRequestSchema.parse(props.send.mock.calls.at(-1)?.[0]);
  expect(req).toMatchObject({
    type: 'command',
    command: {
      type: 'add_clip',
      trackId,
      clip: {
        range: { startTick, endTick: startTick + 96000 },
        takes: [
          {
            payload: {
              kind: 'media',
              assetId: asset.id,
              sourceRange: { startTick: 60000, endTick: 156000 },
            },
          },
        ],
      },
    },
  });
  const preview = resourceProps('preview');
  const locked = renderActions(<AssetAnalysisDetail {...preview} asset={asset} analysis={done} />);
  expect(() => locked.click('插入到时间轴')).toThrow('无法点击');
  expect(preview.send).not.toHaveBeenCalled();
});

it('搜索跨视频和音频分组，归一化匹配，覆盖率包含跳过项，结果行可直接入轨', () => {
  const props = resourceProps();
  const skipped = { ...audio, id: 'sfx' };
  const assets = [video, audio, skipped, { ...video, id: 'image', kind: 'image' as const }];
  const read = vi.spyOn(understanding, 'useAssetUnderstanding').mockReturnValue({ detail });
  vi.mocked(React.useState).mockImplementationOnce(() => ['strAsSe ος', vi.fn()]);
  const { html, click } = renderActions(
    <TranscriptSearch
      {...props}
      view={{ ...props.view, work: { ...props.view.work, assets } }}
      assetAnalysis={{ video: done, audio: done, sfx: { ...done, status: 'skipped' } }}
    />,
  );
  expect(html).toContain('已转写 2 / 3 个视听素材');
  for (const asset of [video, audio]) {
    expect(html).toContain('aria-label="' + asset.location.path.split('/').at(-1) + '"');
    expect(read).toHaveBeenCalledWith(asset.id, done, false);
  }
  expect(html.split(line.text)).toHaveLength(3);
  click('插入到时间轴');
  expect(props.send).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'command' }));
});

it('音频素材列表可展开导入音频的详情，跳过的宿主音效只保留常规操作', () => {
  const props = resourceProps();
  const assetAnalysis = { audio: done, sfx: { ...done, status: 'skipped' as const } };
  const view = {
    ...props.view,
    work: {
      ...props.view.work,
      assets: [
        audio,
        {
          ...audio,
          id: 'sfx',
          location: { kind: 'archived' as const, path: 'assets/sfx-pop.wav' },
        },
      ],
    },
  };
  const read = vi
    .spyOn(understanding, 'useAssetUnderstanding')
    .mockReturnValue({ detail: { ...detail, shots: [] } });
  function draw(expanded?: string) {
    const state = vi.mocked(React.useState);
    const toggle = vi.fn();
    for (const value of ['assets', 'music', expanded])
      state.mockImplementationOnce(() => [value, toggle]);
    return { ...renderActions(<AudioTab {...props} {...{ assetAnalysis, view }} />), toggle };
  }
  const collapsed = draw();
  expect(collapsed.html).toContain('sfx-pop.wav');
  expect(collapsed.html.split('aria-expanded="false"')).toHaveLength(2);
  collapsed.click('1 句');
  expect(collapsed.toggle).toHaveBeenCalledWith(audio.id);
  expect(draw(audio.id).html).toContain(line.text);
  expect(read).toHaveBeenCalledExactlyOnceWith(audio.id, done, true);
});

it('播放头在定稿片段内时保留原片段位置，跳过前方更近的空位', () => {
  const props = resourceProps();
  const occupied = { startTick: 300000, endTick: 540000 };
  const { work, timeline } = props.view;
  const view = {
    ...props.view,
    work: {
      ...work,
      tracks: work.tracks.map((track) => ({
        ...track,
        clips: track.clips.map((clip) => ({
          ...clip,
          range: occupied,
          locks: { ...clip.locks, locked: true },
        })),
      })),
    },
    timeline: { ...timeline, clips: timeline.clips.map((clip) => ({ ...clip, range: occupied })) },
  };
  vi.spyOn(understanding, 'useAssetUnderstanding').mockReturnValue({ detail });
  renderActions(
    <AssetAnalysisDetail {...props} view={view} tick={310000} asset={video} analysis={done} />,
  ).click('插入到时间轴');
  expect(props.send).toHaveBeenCalledExactlyOnceWith({
    type: 'command',
    command: expect.objectContaining({
      type: 'add_clip',
      trackId: 'main',
      clip: expect.objectContaining({ range: { startTick: 540000, endTick: 636000 } }),
    }),
  });
});

it('已转写视频可往返两种模式，音频只显示逐句列表', () => {
  const edit = vi.fn();
  vi.mocked(React.useState).mockImplementationOnce(() => [false, edit]);
  const list = expanded(detail.transcript);
  list.click('文字精剪');
  expect(edit).toHaveBeenCalledWith(true);
  vi.mocked(React.useState).mockImplementationOnce(() => [true, edit]);
  const editor = expanded(detail.transcript);
  expect(editor.html).toContain('生成口播粗剪');
  editor.click('逐句列表');
  expect(edit).toHaveBeenLastCalledWith(false);
  expect(
    renderActions(<AssetAnalysisDetail {...resourceProps()} asset={audio} analysis={done} />).html,
  ).not.toContain('文字精剪');
});

it('选句与开关重算预览，过期统计不能启用提交，按当前设置生成粗剪', async () => {
  const props = resourceProps(),
    lines = [line, { ...line, startTick: 160000, endTick: 180000, text: '第二句' }];
  const preview: TalkingHeadPreview = {
    sentences: lines.map((l, i) => ({
      segmentIndex: i,
      sourceRange: { startTick: l.startTick, endTick: l.endTick },
      text: l.text,
      selected: true,
      kept: true,
      removedRanges: (['pause', 'filler', 'repeat'] as const).map((reason, i) => ({
        startTick: i,
        endTick: i + 1,
        reason,
      })),
    })),
    originalDurationTicks: 180000,
    editedDurationTicks: 90000,
    savedDurationTicks: 90000,
    removedPauseCount: 1,
    removedFillerCount: 2,
    removedRepeatCount: 3,
    punchInCount: 4,
    keptSegmentCount: 2,
    wordLevelAvailable: true,
  };
  const read = vi
    .fn<NonNullable<React.ContextType<typeof TalkingHeadPreviewContext>>>()
    .mockResolvedValue(preview);
  const defaults = {
    selectedSegmentIndices: [0, 1],
    trimLongPauses: true,
    removeFillers: true,
    jumpCutPunchIn: true,
  };
  const options = {
    selectedSegmentIndices: [0],
    trimLongPauses: false,
    removeFillers: false,
    jumpCutPunchIn: false,
  };
  let cleanup: ReturnType<React.EffectCallback> = undefined;
  let previousDeps: React.DependencyList | undefined;
  const switches = vi.spyOn(ui, 'Switch');
  const state: unknown[] = [];
  // 静态渲染没有提交阶段；保留钩子状态，仅在依赖变化后交接上一轮的 effect。
  function draw(view = props.view) {
    let index = 0;
    const drawState = (initial?: unknown): [unknown, React.Dispatch<unknown>] => {
      const slot = index++;
      if (!(slot in state)) state[slot] = typeof initial === 'function' ? initial() : initial;
      return [
        state[slot],
        (update: unknown) => {
          state[slot] = typeof update === 'function' ? update(state[slot]) : update;
        },
      ];
    };
    for (let i = 0; i < 4; i++) vi.mocked(React.useState).mockImplementationOnce(drawState);
    vi.mocked(React.useEffect).mockImplementationOnce((setup, deps) => {
      if (previousDeps && deps?.every((d, i) => d === previousDeps?.[i])) return;
      cleanup?.();
      previousDeps = deps;
      cleanup = setup();
    });
    switches.mockClear();
    const rendered = renderActions(
      <TalkingHeadPreviewContext.Provider value={read}>
        <TalkingHeadEditor {...props} view={view} asset={video} lines={lines} />
      </TalkingHeadPreviewContext.Provider>,
    );
    return rendered;
  }
  let resolveFirst: (preview: TalkingHeadPreview) => void = () => {};
  const first = new Promise<TalkingHeadPreview>((resolve) => {
    resolveFirst = resolve;
  });
  read.mockReturnValueOnce(first);
  const initial = draw();
  expect(() => initial.click('生成口播粗剪')).toThrow('无法点击');
  expect(read).toHaveBeenLastCalledWith(video.id, defaults);
  initial.click('第二句');
  draw();
  expect(read).toHaveBeenLastCalledWith(video.id, { ...defaults, selectedSegmentIndices: [0] });
  await Promise.resolve();
  resolveFirst({ ...preview, keptSegmentCount: 0 });
  await Promise.resolve();
  const selected = draw();
  expect(selected.html).toContain('已排除');
  expect(selected.html).toContain('00:03.0 → 00:01.5');
  expect(selected.html).toContain('省去 1.5 秒');
  for (const label of ['停顿', '语气词', '重复'])
    expect(selected.html).toContain('>' + label + '</small>');
  const flip = (name: string) => {
    const control = switches.mock.calls.find(([p]) => p['aria-label'] === name)?.[0];
    if (!control) throw Error('缺少开关');
    control.onChange(!control.checked);
  };
  flip('去长气口');
  flip('去语气词与重复');
  flip('跳剪轻推近');
  flip('影院字幕');
  read.mockResolvedValue({ ...preview, wordLevelAvailable: false });
  draw();
  await Promise.resolve();
  const sentence = draw();
  expect(read).toHaveBeenLastCalledWith(video.id, {
    selectedSegmentIndices: [0],
    trimLongPauses: false,
    removeFillers: false,
    jumpCutPunchIn: false,
  });
  expect(sentence.html).toContain('当前为句级转写，仅支持按句删减与句间气口裁剪');
  let finish = () => {};
  props.send.mockReturnValueOnce(
    new Promise<boolean>((resolve) => {
      finish = () => resolve(true);
    }),
  );
  sentence.click('生成口播粗剪');
  expect(DesktopRequestSchema.parse(props.send.mock.calls[0]?.[0])).toEqual({
    type: 'apply_talking_head_cut',
    assetId: video.id,
    ...options,
  });
  expect(() => draw().click('正在生成粗剪…')).toThrow('无法点击');
  finish();
  await Promise.resolve();
  expect(() => draw(resourceProps('preview').view).click('生成口播粗剪')).toThrow('无法点击');
  flip('影院字幕');
  const ready = draw();
  ready.click('生成口播粗剪');
  expect(props.send).toHaveBeenLastCalledWith({
    type: 'apply_talking_head_cut',
    assetId: video.id,
    ...options,
    subtitleStyle: 'cinema',
  });
  await Promise.resolve();
  ready.click('清空');
  read.mockResolvedValue({ ...preview, keptSegmentCount: 0 });
  draw();
  await Promise.resolve();
  const empty = draw();
  expect(read).toHaveBeenLastCalledWith(video.id, { ...options, selectedSegmentIndices: [] });
  expect(() => empty.click('生成口播粗剪')).toThrow('无法点击');
  empty.click('全选');
  draw();
  expect(read).toHaveBeenLastCalledWith(video.id, { ...options, selectedSegmentIndices: [0, 1] });
});

it('视觉、音频、批注、镜头和转写引用原始标识，搜索过滤后仍使用素材内的句序号', () => {
  const props = resourceProps();
  const view = {
    ...props.view,
    work: {
      ...props.view.work,
      assets: [video, audio],
      annotations: [{ id: 'note', atTick: 100, text: '放慢这里', status: 'open' as const }],
    },
  };
  const api = { addReference: vi.fn(), setSelectionReferences: vi.fn() };
  const draw = (child: React.ReactElement) =>
    renderActions(<DirectorComposerContext value={api}>{child}</DirectorComposerContext>);
  draw(<AssetsTab {...props} view={view} />).click('引用素材 采访.webm');
  draw(<AudioTab {...props} view={view} />).click('引用素材 采访.wav');
  draw(<NotesTab {...props} view={view} />).click('交给导演 批注 放慢这里');
  vi.spyOn(understanding, 'useAssetUnderstanding').mockReturnValue({
    detail: {
      ...detail,
      transcript: {
        status: 'done',
        segments: [{ startTick: 0, endTick: 30000, text: '开场' }, line],
      },
    },
  });
  const expanded = draw(<AssetAnalysisDetail {...props} asset={video} analysis={done} />);
  expanded.click('引用镜头 2');
  expanded.click('引用台词 第 1 句');
  vi.mocked(React.useState).mockImplementationOnce(() => ['strasse', vi.fn()]);
  const results = draw(<TranscriptSearch {...props} view={view} assetAnalysis={{ video: done }} />);
  expect(results.html).not.toContain('开场');
  results.click('引用台词 第 2 句');
  expect(api.addReference.mock.calls).toEqual([
    [{ kind: 'asset', assetId: 'video', label: '采访.webm' }],
    [{ kind: 'asset', assetId: 'audio', label: '采访.wav' }],
    [{ kind: 'annotation', annotationId: 'note', label: '批注：放慢这里' }],
    [{ kind: 'shot', assetId: 'video', shotIndex: 1, label: '采访.webm · 镜头 2' }],
    [{ kind: 'transcript', assetId: 'video', segmentIndex: 0, label: '“开场”' }],
    [{ kind: 'transcript', assetId: 'video', segmentIndex: 1, label: '“' + line.text + '”' }],
  ]);
  expect(props.send).not.toHaveBeenCalled();
});

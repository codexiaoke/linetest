import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  type AssetAnalysisStatus,
  type AssetRecord,
  type AssetUnderstandingDetail,
} from '@linetest/contracts';
import { DirectorComposerContext } from '../../../shared/model';
import { AssetsTab } from '../tabs/AssetsTab';
import { NotesTab } from '../tabs/NotesTab';
import { AssetAnalysisBadge, AssetAnalysisDetail } from '../components/AssetAnalysis';
import { isTranscribable, TranscriptSearch } from '../components/TranscriptSearch';
import { AudioTab } from '../tabs/AudioTab';
import * as understanding from '../model/useAssetUnderstanding';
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
    ['quality', '画面质量'],
    ['composition', '构图'],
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
    (transcriptStatus === 'not_applicable' ? '' : '2 镜头 · ') + label,
  );
  const { html } = badge({ ...done, transcriptStatus }, audio);
  expect(html).toContain(label);
  expect(html).not.toContain(' 镜头 · ');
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

it('展开云端待确认素材只显示去向，点击同意才发送音轨', () => {
  const consent = expanded({ status: 'awaiting_consent' });
  expect(consent.html).toContain('该素材的音轨将发送到你在「语音识别」里配置的云端识别服务');
  expect(consent.send).not.toHaveBeenCalled();
  consent.click('发送音轨并识别');
  expect(consent.send).toHaveBeenCalledExactlyOnceWith({
    type: 'transcribe_asset',
    assetId: video.id,
  });
});

it('尚未配置时只打开识别设置，不发送素材或执行转写', () => {
  const config = expanded({ status: 'not_configured' });
  expect(config.html).toContain('开启语音识别后可自动生成逐句字幕与口播精剪');
  config.click('配置语音识别');
  expect(config.send).not.toHaveBeenCalled();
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

it.each([video, audio])('视听素材按句展示原片时间与引用，精剪只填草稿，不直接入轨', (asset) => {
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
  expect(html).toContain('引用台词 第 1 句');
  expect(html).toContain('00:01.000');
  expect(html).not.toMatch(/插入到时间轴|文字精剪/);
  const preview = resourceProps('preview');
  const locked = renderActions(<AssetAnalysisDetail {...preview} asset={asset} analysis={done} />);
  expect(() => locked.click('插入到时间轴')).toThrow('无法点击');
  expect(preview.send).not.toHaveBeenCalled();
});

it.each([video, audio])('素材详情透传删留建议，只把该素材与精剪草稿交给导演', (asset) => {
  const props = resourceProps();
  const api = { suggest: vi.fn(), addReference: vi.fn(), setSelectionReferences: vi.fn() };
  const filler = { startTick: 0, endTick: 30000, text: '嗯' };
  vi.spyOn(understanding, 'useAssetUnderstanding').mockReturnValue({
    detail: {
      shots: [],
      transcript: { status: 'done', segments: [filler, line] },
      cleanSegments: [line],
    },
  });
  const { html, click } = renderActions(
    <DirectorComposerContext value={api}>
      <AssetAnalysisDetail {...props} asset={asset} analysis={{ ...done, segmentCount: 2 }} />
    </DirectorComposerContext>,
  );
  expect(html).toContain('拟保留 1 / 2 句');
  expect(html).toContain('系统建议剔除 1 句');
  expect(api.addReference).not.toHaveBeenCalled();
  expect(api.suggest).not.toHaveBeenCalled();
  click('交给导演精剪');
  expect(api.addReference).toHaveBeenCalledExactlyOnceWith({
    kind: 'asset',
    assetId: asset.id,
    label: asset.kind === 'audio' ? '采访.wav' : '采访.webm',
  });
  expect(api.suggest).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('剔除第 1 句“嗯”'));
  expect(api.addReference).toHaveBeenCalledBefore(api.suggest);
  expect(api.suggest.mock.calls[0]?.[0]).not.toContain('/synthetic/');
  expect(api.suggest.mock.calls[0]?.[0].includes('syncVoice')).toBe(asset.kind === 'video');
  expect(props.send).not.toHaveBeenCalled();
});

it.each(['dark', 'light'])('%s 主题镜头有问题才显示角标，合并可访问名称和悬停说明', (theme) => {
  const qualities: AssetUnderstandingDetail['shots'][number]['quality'][] = [
    { grade: 'warn', issues: ['blurry', 'shaky'] },
    { grade: 'bad', issues: ['dark', 'unusable'] },
    { grade: 'bad', issues: ['overexposed'] },
    { grade: 'good', issues: [] },
    undefined,
  ];
  const shots = qualities.map((quality, index) => ({
    index,
    startTick: index * 60000,
    endTick: (index + 1) * 60000,
    score: 0,
    jpeg: new Uint8Array([1]),
    quality,
  }));
  vi.spyOn(understanding, 'useAssetUnderstanding').mockReturnValue({
    detail: { ...detail, shots },
  });
  const { html } = renderActions(
    <main data-theme={theme}>
      <AssetAnalysisDetail
        {...resourceProps()}
        asset={video}
        analysis={{ ...done, shotCount: shots.length }}
      />
    </main>,
  );
  expect(html.match(/role="img"/g)).toHaveLength(3);
  for (const name of ['画面模糊、画面抖动', '画面过暗、疑似废片', '画面过曝']) {
    expect(html).toContain('aria-label="' + name + '" title="' + name + '"><svg');
  }
});

it('补算质量失败仍可展开详情并单独重试', () => {
  const { html, click, send } = badge({ ...done, error: '无法分析画面质量' });
  expect(html).toContain('2 镜头 · 1 句');
  expect(html).toContain('无法分析画面质量');
  click('重试');
  expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'retry_asset_analysis', assetId: video.id });
});

it('搜索跨视频和音频分组，归一化匹配，覆盖率排除跳过项，结果行仅可引用', () => {
  const props = resourceProps();
  const skipped = { ...audio, id: 'sfx' };
  const assets = [video, audio, skipped, { ...video, id: 'image', kind: 'image' as const }];
  const read = vi.spyOn(understanding, 'useAssetUnderstanding').mockReturnValue({ detail });
  vi.mocked(React.useState).mockImplementationOnce(() => ['strAsSe ος', vi.fn()]);
  const { html } = renderActions(
    <TranscriptSearch
      {...props}
      view={{ ...props.view, work: { ...props.view.work, assets } }}
      assetAnalysis={{ video: done, audio: done, sfx: { ...done, status: 'skipped' } }}
    />,
  );
  expect(html).toContain('已转写 2 / 2 个视听素材');
  for (const asset of [video, audio]) {
    expect(html).toContain('aria-label="' + asset.location.path.split('/').at(-1) + '"');
    expect(read).toHaveBeenCalledWith(asset.id, done, false);
  }
  expect(html.split(line.text)).toHaveLength(3);
  expect(html.match(/引用台词 第 1 句/g)).toHaveLength(2);
  expect(html).not.toMatch(/插入到时间轴|交给导演精剪|按建议|保留第/);
  expect(props.send).not.toHaveBeenCalled();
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
  const api = { suggest: vi.fn(), addReference: vi.fn(), setSelectionReferences: vi.fn() };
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

it('转写适用性只看明确状态，排除宿主归档音频，保留同名外部文件', () => {
  for (const prefix of ['tts', 'bgm', 'sfx', 'voice-extract']) {
    const path = 'assets/' + prefix + '-test.wav';
    expect(isTranscribable({ ...audio, location: { kind: 'archived', path } }, done)).toBe(false);
    expect(isTranscribable({ ...audio, location: { kind: 'external', path } }, done)).toBe(true);
  }
  expect(isTranscribable(video, undefined)).toBe(false);
  expect(isTranscribable(video, { ...done, transcriptStatus: undefined })).toBe(false);
  for (const transcriptStatus of ['no_audio', 'not_applicable'] as const)
    expect(isTranscribable(audio, { ...done, transcriptStatus })).toBe(false);
  for (const transcriptStatus of [
    'done',
    'failed',
    'not_configured',
    'awaiting_consent',
    'transcribing',
  ] as const)
    expect(isTranscribable(video, { ...done, transcriptStatus })).toBe(true);
});

it('无适用素材则隐藏计数，待确认只进分母，补转写保留可用句段', () => {
  const props = resourceProps();
  const view = { ...props.view, work: { ...props.view.work, assets: [video, audio] } };
  function count(transcriptStatus: AssetAnalysisStatus['transcriptStatus']) {
    return renderActions(
      <TranscriptSearch
        view={view}
        assetAnalysis={{
          video: { ...done, transcriptStatus: 'no_audio' },
          audio: { ...done, transcriptStatus },
        }}
      />,
    ).html;
  }
  expect(count('not_applicable')).not.toContain('已转写');
  expect(count('awaiting_consent')).toContain('已转写 0 / 1 个视听素材');
  expect(count('transcribing')).toContain('已转写 1 / 1 个视听素材');
});

it('导演卡归档的底乐与音效即使已有转写也不计入，生成目录里的视频照常统计', () => {
  const props = resourceProps();
  const path = 'assets/generated/audio-package-' + audio.sha256 + '.wav';
  const music = { ...audio, location: { kind: 'archived' as const, path } };
  expect(isTranscribable(music, done)).toBe(false);
  expect(
    isTranscribable(
      { ...music, location: { kind: 'archived', path: 'assets/generated/track.wav' } },
      done,
    ),
  ).toBe(false);
  expect(
    isTranscribable(
      { ...video, location: { kind: 'archived', path: 'assets/generated/movie.mp4' } },
      done,
    ),
  ).toBe(true);
  const view = { ...props.view, work: { ...props.view.work, assets: [video, music] } };
  const assetAnalysis = { video: { ...done, transcriptStatus: 'no_audio' as const }, audio: done };
  expect(
    renderActions(<TranscriptSearch view={view} assetAnalysis={assetAnalysis} />).html,
  ).not.toContain('已转写');
});

it('详情默认不画框，打开显示三类占用图例和归一化框，旧结果不出现开关', () => {
  const props = resourceProps();
  const read = vi.spyOn(understanding, 'useAssetUnderstanding').mockReturnValue({ detail });
  const draw = () =>
    renderActions(<AssetAnalysisDetail {...props} asset={video} analysis={done} />).html;
  expect(draw()).not.toContain('显示检测框');
  const box = { x: 0.2, y: 0.1, width: 0.3, height: 0.4, confidence: 0.7 };
  const composition = {
    faceCount: 1,
    faces: [box],
    subjects: [{ ...box, category: 'person' }],
    text: [box],
    emptyArea: null,
  };
  read.mockReturnValue({
    detail: { ...detail, shots: detail.shots.map((s) => ({ ...s, composition })) },
  });
  const before = draw();
  expect(before).toContain('aria-label="显示检测框"');
  expect(before).not.toContain('non-scaling-stroke');
  vi.mocked(React.useState).mockImplementationOnce(() => [true, vi.fn()]);
  const after = draw();
  for (const name of ['人脸', '主体', '文字']) expect(after).toContain(name);
  expect(after.match(/non-scaling-stroke/g)).toHaveLength(3);
  expect(after).toContain('x="0.2" y="0.1" width="0.3" height="0.4"');
});

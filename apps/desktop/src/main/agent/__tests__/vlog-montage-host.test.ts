import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AutoEditBranches,
  WorkDocumentSchema,
  type AssetUnderstanding,
  type WorkDocument,
} from '@linetest/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { JobQueue } from '../../infra/job-queue.js';
import { coreDomain, unavailableFrames } from '../../infra/ports.js';
import { sha256 } from '../../infra/media/scene-files.js';
import { synthesizeSfxPreset } from '../../domains/speech/audio/sfx-synth.js';
import { SessionLog } from '../../domains/work/storage/session-log.js';
import { videoTool } from '../video-tools/video-tools.js';
import { applyVlogMontageDirect, previewVlogMontage } from '../session/vlog-montage-host.js';
import { WorkEditor } from '../../domains/work/editor/work-editor.js';
import { WorkRepository } from '../../domains/work/storage/work-repository.js';

const options = {
  clips: [
    { assetId: 'sea', cameraRec: {} },
    { assetId: 'pier', locationStamp: { location: '渔港' } },
    { assetId: 'sea', polaroidNote: { title: '日落' }, transitionKind: 'cut' },
    { assetId: 'pier', chapterCard: { chapter: '02', title: '归途' } },
  ],
  openingTitle: { title: '沿海散步' },
  letterbox: { filmStock: 'KODAK 5207 · 24FPS' },
  overlayTrackId: 'overlay',
};
const repos: WorkRepository[] = [];
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'lt-vlog-'));
  const work = coreDomain.create('旅行', '16:9');
  for (const id of ['sea', 'pier'])
    work.assets.push({
      id,
      kind: 'video',
      durationTicks: 960000,
      sha256: sha256(id),
      licenseStatus: 'owned',
      location: { kind: 'external', path: join(dir, 'private-source', id + '.mp4') },
    });
  const repo = WorkRepository.create(dir, work);
  repos.push(repo);
  const editor = new WorkEditor(repo, new SessionLog(repo.index, () => {}), coreDomain, () => {});
  const queue = new JobQueue();
  const propose = async (extra = {}) =>
    AutoEditBranches.vlog_montage.output.parse(
      await videoTool({
        editor,
        queue,
        frames: unavailableFrames,
        name: 'propose_auto_edit',
        input: { kind: 'vlog_montage', summary: '海边蒙太奇', ...options, ...extra },
        request: new AbortController().signal,
      }),
    );
  return { dir, repo, editor, propose };
}
afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.close();
    rmSync(repo.directory, { recursive: true, force: true });
  }
});

function files(dir: string) {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
}
function scenePaths(work: WorkDocument) {
  return work.tracks.flatMap((t) =>
    t.clips.flatMap((c) =>
      c.takes.flatMap(({ payload }) => (payload.kind === 'custom_scene' ? [payload.path] : [])),
    ),
  );
}

it('无分析可按素材时长预览，有缓存则采用镜头与外部音乐拍点，预览不改磁盘也不返回路径', () => {
  const { dir, repo, editor } = fixture();
  editor.command({
    type: 'register_asset',
    asset: {
      id: 'song',
      kind: 'audio',
      sha256: sha256('song'),
      licenseStatus: 'licensed',
      location: { kind: 'external', path: join(dir, 'private-source', 'song.wav') },
      durationTicks: 600000,
    },
  });
  const before = files(dir).map((path) => [path, sha256(readFileSync(path))]);
  const preview = previewVlogMontage(repo.work, undefined, options);
  expect(preview).toMatchObject({ clipCount: 4, bpm: 120, overlayCount: 6, ambienceEnabled: true });
  const understanding = (id: string): AssetUnderstanding | undefined => {
    const base = {
      analyzerRevision: 1,
      sha256: sha256(id),
      analyzedAt: '2026-01-01T00:00:00Z',
      keyframes: [],
    };
    if (id === 'song')
      return {
        ...base,
        kind: 'audio',
        shots: [],
        transcript: { status: 'not_configured' },
        audio: {
          hasAudio: true,
          silences: [],
          integratedLoudnessLufs: -14,
          loudnessRangeLu: 2,
          truePeakDbtp: -1,
          bpm: 90,
          beats: [0, 40000, 80000, 120000],
        },
      };
    if (id === 'sea')
      return {
        ...base,
        kind: 'video',
        audio: { hasAudio: false },
        transcript: { status: 'no_audio' },
        durationTicks: 960000,
        shots: [
          { index: 0, score: 0, startTick: 0, endTick: 360000 },
          { index: 1, score: 50, startTick: 360000, endTick: 960000 },
        ],
        keyframes: [0, 1].map((index) => ({
          shotIndex: index,
          tick: index * 360000,
          file: 'keyframes/shot-000' + index + '.jpg',
          sha256: sha256('frame'),
        })),
      };
  };
  const external = previewVlogMontage(
    repo.work,
    { understanding },
    { ...options, bgmAssetId: 'song' },
  );
  expect(external).toMatchObject({ bpm: 90, bgmLabel: 'song.wav' });
  expect(external.clips[0]?.sourceRange.startTick).toBeGreaterThanOrEqual(360000);
  expect(JSON.stringify([preview, external])).not.toMatch(/private-source|keyframes\/|assets\//);
  expect(() => previewVlogMontage(repo.work, undefined, { ...options, bgmAssetId: 'sea' })).toThrow(
    '音乐素材',
  );
  expect(files(dir).map((path) => [path, sha256(readFileSync(path))])).toEqual(before);
});

it('导演单卡可试看全部模板与微音效，接受后文件归档、清单有效且同指纹复用', async () => {
  const { dir, repo, editor, propose } = fixture();
  const before = repo.work;
  const { card, placements, ...summary } = await propose();
  expect(placements).toMatchObject([
    {
      mode: 'default',
      placement: 'center',
      warnings: [expect.stringContaining('没有可用的构图数据')],
    },
    {
      mode: 'default',
      placement: 'top_left',
      warnings: [expect.stringContaining('没有可用的构图数据')],
    },
    {
      mode: 'default',
      placement: 'center',
      warnings: [expect.stringContaining('没有可用的构图数据')],
    },
  ]);
  expect(card.summary).toBe('海边蒙太奇');
  expect(summary).toEqual(previewVlogMontage(before, undefined, options));
  expect(card.status).toBe('pending');
  expect(repo.work).toBe(before);
  expect(card.stagingScenePaths).toHaveLength(6);
  const { stagedSources, work } = editor.previewCard(card.cardId);
  expect([...stagedSources.keys()]).toEqual(card.stagingScenePaths);
  for (const path of card.stagingScenePaths)
    expect(stagedSources.get(path)).toEqual(readFileSync(join(dir, path), 'utf8'));
  editor.review(card.cardId, 'preview');
  expect(editor.view().work).toEqual(work);
  expect(() => applyVlogMontageDirect(editor, undefined, options)).toThrow('试看');
  const audio = work.assets.filter((a) => a.kind === 'audio');
  expect(audio).toHaveLength(4);
  for (const a of audio) {
    expect(a.location.path).toMatch(/^assets\/generated\/audio-package-draft-/);
    expect(sha256(readFileSync(join(dir, a.location.path)))).toBe(a.sha256);
  }
  expect(work.tracks.filter((t) => t.kind === 'audio' && t.clips.length)).toHaveLength(3);
  expect(work.tracks.find((t) => t.id === 'main')?.clips[0]?.effects.map((e) => e.kind)).toEqual([
    'color_grade',
    'zoom',
  ]);
  expect(work.transitions).toHaveLength(2);
  expect(
    work.tracks.filter((t) => t.kind === 'overlay').map((t) => t.clips.map((c) => c.title)),
  ).toEqual([['沿海散步', '渔港', '日落', '归途'], ['取景框'], ['宽银幕黑边']]);
  editor.review(card.cardId, 'accept');
  expect(
    WorkDocumentSchema.parse(JSON.parse(readFileSync(join(dir, 'linetest.json'), 'utf8'))),
  ).toEqual(repo.work);
  const archived = repo.work.assets.filter((a) => a.kind === 'audio');
  expect(archived).toHaveLength(4);
  for (const a of archived) {
    expect(a.location.path).toBe(`assets/generated/audio-package-${a.sha256}.wav`);
    expect(sha256(readFileSync(join(dir, a.location.path)))).toBe(a.sha256);
  }
  for (const path of scenePaths(repo.work)) {
    expect(path).toMatch(/^scenes\/vlog-overlay_/);
    expect(readFileSync(join(dir, path), 'utf8')).toEqual(
      stagedSources.get(path.replace('scenes/', 'scenes/.staging/')),
    );
  }
  for (const path of [...card.stagingScenePaths, ...audio.map((a) => a.location.path)])
    expect(existsSync(join(dir, path))).toBe(false);
  const next = await propose();
  expect(editor.previewCard(next.card.cardId).work.assets).toEqual(repo.work.assets);
  expect(readdirSync(join(dir, 'assets/generated'))).toHaveLength(4);
});

it.each(['reject', 'withdraw', 'supersede'] as const)(
  '%s 回收旧卡的暂存音频、模板和固化副本',
  async (action) => {
    const { dir, repo, editor, propose } = fixture();
    const before = repo.work;
    const { card } = await propose();
    editor.review(card.cardId, 'preview');
    const owned = ['assets/generated', 'scenes/.staging', '.linetest/staged-snapshots'].flatMap(
      (p) => files(join(dir, p)),
    );
    expect(owned).toHaveLength(16);
    if (action === 'reject') editor.review(card.cardId, 'reject');
    else if (action === 'withdraw') editor.withdraw(card.cardId, '重排镜头');
    else {
      const next = await propose({ supersedesCardId: card.cardId });
      expect(next.card.supersedesCardId).toBe(card.cardId);
      expect(editor.previewCard(next.card.cardId).stagedSources.size).toBe(6);
      editor.review(next.card.cardId, 'reject');
    }
    expect(editor.view().status).toBe('base');
    expect(repo.work).toBe(before);
    for (const path of owned) expect(existsSync(path)).toBe(false);
    for (const path of ['assets', 'scenes', '.linetest/staged-snapshots'])
      expect(files(join(dir, path))).toEqual([]);
  },
);

it('直接应用一次提交，单步撤销与重做保留可读原件；定稿冲突整组拒绝', () => {
  const { dir, repo, editor } = fixture();
  const before = repo.work;
  expect(applyVlogMontageDirect(editor, undefined, options)).toEqual(
    previewVlogMontage(before, undefined, options),
  );
  const after = repo.work;
  expect(editor.undoCount).toBe(1);
  const paths = [
    ...scenePaths(after),
    ...after.assets.filter((a) => a.kind === 'audio').map((a) => a.location.path),
  ];
  expect(paths).toHaveLength(10);
  expect(paths).toContain('assets/sfx-whoosh.wav');
  expect(paths).toContain('assets/sfx-pop.wav');
  expect(paths).toContain('assets/bgm-coastal_breeze.wav');
  expect(paths).toContain('assets/bgm-ocean_ambience.wav');
  editor.history('undo');
  expect(repo.work).toEqual(before);
  editor.history('redo');
  expect(repo.work).toEqual(after);
  for (const path of paths) expect(existsSync(join(dir, path))).toBe(true);
  const first = after.tracks.find((t) => t.kind === 'main')?.clips[0];
  assert(first);
  editor.command({ type: 'lock_clip', clipId: first.id });
  const locked = repo.work;
  const prior = files(dir);
  expect(() => applyVlogMontageDirect(editor, undefined, { ...options, startTick: 0 })).toThrow(
    '定稿',
  );
  expect(repo.work).toBe(locked);
  expect(files(dir)).toEqual(prior);
});

it('直接应用遇到同名异内容文件或清单写入失败时回收本批文件；制卡失败也回收模板', async () => {
  const { dir, repo, editor, propose } = fixture();
  const other = join(dir, 'assets/bgm-ocean_ambience.wav');
  writeFileSync(other, '保留原文件');
  expect(() => applyVlogMontageDirect(editor, undefined, options)).toThrow('归档文件内容');
  expect(readFileSync(other, 'utf8')).toBe('保留原文件');
  expect(files(join(dir, 'assets'))).toEqual([other]);
  rmSync(other);
  vi.spyOn(repo, 'save').mockImplementationOnce(() => {
    throw new Error('模拟清单写入失败');
  });
  expect(() => applyVlogMontageDirect(editor, undefined, options)).toThrow('模拟清单写入失败');
  vi.spyOn(repo, 'saveProposal').mockImplementationOnce(() => {
    throw new Error('模拟制卡失败');
  });
  await expect(propose()).rejects.toThrow('模拟制卡失败');
  for (const path of ['assets', 'scenes']) expect(files(join(dir, path))).toEqual([]);
  expect(editor.undoCount).toBe(0);
});

it('底乐与环境音选择同一预设时只归档一份，后续剪辑复用素材并避开占用的叠加轨', async () => {
  const { repo, dir, editor, propose } = fixture();
  const ocean = { ...options, includeTransitionSfx: false, bgmPresetId: 'ocean_ambience' };
  applyVlogMontageDirect(editor, undefined, ocean);
  const assets = repo.work.assets;
  expect(assets.filter((a) => a.kind === 'audio')).toHaveLength(1);
  expect(files(join(dir, 'assets'))).toEqual([join(dir, 'assets/bgm-ocean_ambience.wav')]);
  editor.command({ type: 'add_track', track: { id: 'main-2', kind: 'main', title: '第二主画' } });
  const overlapping = { ...ocean, startTick: 0, mainTrackId: 'main-2' };
  await expect(propose(overlapping)).rejects.toThrow('指定的叠加轨');
  const { card } = await propose({ ...overlapping, overlayTrackId: undefined });
  expect(
    card.commands.filter((c) => c.type === 'add_track' && c.track.kind === 'overlay'),
  ).toHaveLength(3);
  expect(files(join(dir, 'assets/generated'))).toEqual([]);
  editor.review(card.cardId, 'accept');
  expect(repo.work.assets).toEqual(assets);
});

it('清单被外部修改时保留外部清单并回收直接应用刚写的文件', () => {
  const { dir, repo, editor } = fixture();
  const manifest = join(dir, 'linetest.json');
  const changed = readFileSync(manifest, 'utf8') + '\n';
  writeFileSync(manifest, changed);
  expect(() => applyVlogMontageDirect(editor, undefined, options)).toThrow('外部修改');
  expect(repo.requiresReopen).toBe(true);
  expect(readFileSync(manifest, 'utf8')).toBe(changed);
  expect(editor.undoCount).toBe(0);
  for (const path of ['assets', 'scenes']) expect(files(join(dir, path))).toEqual([]);
});

it('极短收尾把气流声裁到片尾，复用无时长的同指纹旧素材与空闲音轨', () => {
  const { editor, repo, dir } = fixture();
  const effect = synthesizeSfxPreset('whoosh');
  writeFileSync(join(dir, 'assets/旧音效.wav'), effect.wav);
  editor.command({
    type: 'register_asset',
    asset: {
      id: 'old-whoosh',
      kind: 'audio',
      sha256: effect.sha256,
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/旧音效.wav' },
    },
  });
  const before = repo.work;
  const summary = applyVlogMontageDirect(editor, undefined, {
    clips: [
      { assetId: 'sea' },
      {
        assetId: 'pier',
        sourceRange: { startTick: 0, endTick: 3000 },
        transitionKind: 'film_flash',
      },
    ],
    bgmPresetId: null,
    includeOceanAmbience: false,
  });
  const tracks = repo.work.tracks.filter((t) => t.kind === 'audio');
  expect(tracks.map((t) => t.id)).toEqual(
    before.tracks.filter((t) => t.kind === 'audio').map((t) => t.id),
  );
  const clip = tracks.flatMap((t) => t.clips)[0];
  expect(clip).toMatchObject({
    range: { startTick: summary.endTick - 13_800, endTick: summary.endTick },
    effects: [{ kind: 'gain', gainDb: -5, range: { startTick: 0, endTick: 13_800 } }],
    takes: [{ payload: { assetId: 'old-whoosh', sourceRange: { startTick: 0, endTick: 13_800 } } }],
  });
  expect(files(join(dir, 'assets'))).toEqual([join(dir, 'assets/旧音效.wav')]);
});

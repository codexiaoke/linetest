import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VideoToolSchemas, EditProposalSchema, type VideoToolName } from '@linetest/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { buildCompactMcpToolResult } from '../../../../acp-bridge/compact-tools.js';
import { runExportPreflight } from '../export-preflight.js';
import { JobQueue } from '../../../infra/job-queue.js';
import { MediaAnalysisError } from '../../media/engine/types.js';
import { coreDomain, unavailableFrames } from '../../../infra/ports.js';
import { sha256 } from '../../../infra/media/scene-files.js';
import { SessionLog } from '../../work/storage/session-log.js';
import { createToolContext } from '../../../agent/video-tools/tool-context.js';
import { proposeMediaEdit } from '../../../agent/video-tools/propose/video-original-audio.js';
import { videoTool } from '../../../agent/video-tools/video-tools.js';
import * as extract from '../../speech/recognition/voice-extract.js';
import { WorkEditor } from '../../work/editor/work-editor.js';
import { cardAudioIds } from '../../work/storage/work-index-db.js';
import { WorkMediaSession } from '../../media/ingest/work-media-session.js';
import { WorkRepository } from '../../work/storage/work-repository.js';
import {
  makeAnalysisVideo,
  testFfmpeg,
} from '../../../__tests__/fixtures/asset-analysis-fixtures.js';
import { tone } from '../../../__tests__/fixtures/media-fixtures.js';

const bytes = tone(96000, 48000);
const wav = {
  bytes,
  sha256: sha256(bytes),
  durationTicks: 120000,
  licenseStatus: 'owned' as const,
};
const take = (id: string, mode?: string) => ({
  id,
  label: id,
  payload: { kind: 'media', assetId: 'v', ...(mode && { sourceAudio: { mode } }) },
});
const add = (id: string, mode?: string) => ({
  type: 'add_clip',
  trackId: 'main',
  clip: {
    id,
    title: id,
    range: { startTick: 0, endTick: 120000 },
    activeTakeId: 'a',
    takes: [take('a', mode)],
  },
});

function videoRepository(directory: string) {
  const initial = coreDomain.create('视频原声', '16:9');
  initial.assets.push({
    kind: 'video',
    id: 'v',
    location: { kind: 'archived', path: 'assets/v.mp4' },
    sha256: sha256('video'),
    licenseStatus: 'owned',
  });
  const repo = WorkRepository.create(directory, initial);
  writeFileSync(join(directory, 'assets/v.mp4'), 'video');
  return repo;
}

async function audioStatus(
  call: (name: VideoToolName, input: unknown) => Promise<unknown>,
  clipId: string,
) {
  const { outline, clips } = VideoToolSchemas.inspect_work.output.parse(
    await call('inspect_work', { clipId, includeOutline: true }),
  );
  const detail = clips?.[0];
  const entry = outline?.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  if (!detail || !entry) throw Error('缺少片段');
  expect(entry.originalAudio).toBe(detail.clip.originalAudio);
  return detail.clip.originalAudio;
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'lt-original-audio-'));
  const directory = join(root, 'work');
  let repo = videoRepository(directory);
  const open = () =>
    new WorkEditor(repo, new SessionLog(repo.index, () => {}), coreDomain, () => {});
  let editor = open();
  const queue = new JobQueue();
  const abort = new AbortController();
  const mediaSession = new WorkMediaSession({
    editor,
    signal: abort.signal,
    isActive: () => true,
    broadcast: () => {},
    ffmpegPath: () => testFfmpeg,
  });
  const file = join(root, 'movie.mp4');
  const call = (name: VideoToolName, input: unknown, signal = abort.signal) =>
    videoTool({
      editor,
      queue,
      frames: unavailableFrames,
      name,
      input,
      request: signal,
      services: {
        mediaSession,
        ffmpegPath: testFfmpeg,
        fetchPluginMedia: async () => ({
          kind: 'video',
          filename: 'movie.mp4',
          bytes: readFileSync(file),
        }),
      },
    });
  const edit = async (commands: unknown[], supersedesCardId?: string) =>
    VideoToolSchemas.edit_timeline.output.options[0].parse(
      await call('edit_timeline', { summary: '放置视频', commands, supersedesCardId }),
    );
  const pending = () => readdirSync(join(directory, '.linetest/pending-audio'));
  const close = () => {
    abort.abort();
    queue.close();
    repo.close();
    rmSync(root, { recursive: true, force: true });
  };
  return {
    file,
    directory,
    call,
    edit,
    status: (clipId: string) => audioStatus(call, clipId),
    pending,
    close,
    // 可调参数只存在于领域提案，仍通过宿主的原声提取与制卡流程。
    proposeTunable(input: unknown) {
      const ctx = createToolContext({
        editor,
        queue,
        inspector: unavailableFrames,
        request: abort.signal,
        services: { mediaSession, ffmpegPath: testFfmpeg },
        base: editor.proposalBase(),
      });
      return proposeMediaEdit(ctx, EditProposalSchema.parse(input));
    },
    get editor() {
      return editor;
    },
    reopen() {
      repo.close();
      repo = WorkRepository.open(directory);
      editor = open();
    },
  };
}

afterEach(() => vi.restoreAllMocks());

it('后卡在另一条轨道复用原声时，按卡撤销点名依赖卡并保留归档文件', async () => {
  const f = setup();
  vi.spyOn(extract, 'extractVideoVoice').mockResolvedValue(wav);
  try {
    const before = f.editor.repo.work;
    const first = await f.edit([add('main-video')]);
    f.editor.review(first.card.cardId, 'accept');
    const audio = f.editor.repo.work.assets.find((a) => a.kind === 'audio');
    if (!audio) throw Error('原声未转正');
    const other = await f.edit([{ ...add('other-video'), trackId: 'overlay' }]);
    f.editor.review(other.card.cardId, 'accept');
    expect(() => f.editor.review(first.card.cardId, 'undo')).toThrow(
      '#' + other.card.cardId.slice(0, 8),
    );
    f.editor.review(other.card.cardId, 'undo');
    f.editor.review(first.card.cardId, 'undo');
    expect(f.editor.repo.work).toEqual(before);
    expect(readFileSync(join(f.directory, audio.location.path))).toEqual(bytes);
    f.editor.history('undo');
    expect(await f.status('main-video')).toBe('on');
  } finally {
    f.close();
  }
});

it('同卡与跨卡只抽一次，独立暂存，取代、撤回和拒绝仅回收各自文件', async () => {
  const f = setup();
  const spy = vi.spyOn(extract, 'extractVideoVoice').mockResolvedValue(wav);
  try {
    const first = await f.edit([add('a'), add('b', 'on')]);
    const [id] = cardAudioIds(first.card);
    if (!id) throw Error('没有原声');
    expect(f.editor.repo.work.assets).toHaveLength(1);
    expect(f.pending()).toEqual([id + '.wav']);
    expect(() => f.editor.readPreviewVoice(id)).toThrow();
    f.editor.review(first.card.cardId, 'preview');
    expect(f.editor.readPreviewVoice(id).equals(bytes)).toBe(true);
    const { resolvePreviewAudio } = f.editor.previewCard(first.card.cardId);
    expect(resolvePreviewAudio(id)).toBe('.linetest/pending-audio/' + id + '.wav');
    const second = await f.edit([add('c')]);
    expect(f.pending()).toHaveLength(2);
    const third = await f.edit([add('d')], first.card.cardId);
    expect(f.pending()).not.toContain(id + '.wav');
    expect(() => resolvePreviewAudio(id)).toThrow();
    await f.call('edit_timeline', { withdrawCardId: third.card.cardId, reason: '重做' });
    expect(f.pending()).toHaveLength(1);
    f.editor.review(second.card.cardId, 'reject');
    expect(f.pending()).toEqual([]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(f.editor.repo.work.tracks[0]?.clips).toEqual([]);
  } finally {
    f.close();
  }
});

it('重开后接受、跨卡去重、原位换候选与定稿锁，预检检查当前原声文件', async () => {
  const f = setup();
  const spy = vi.spyOn(extract, 'extractVideoVoice').mockResolvedValue(wav);
  try {
    const first = await f.edit([add('movie')]);
    const reuse = await f.edit([add('other')]);
    f.reopen();
    f.editor.review(first.card.cardId, 'accept');
    f.editor.review(reuse.card.cardId, 'accept');
    expect(await f.status('movie')).toBe('on');
    expect(f.pending()).toEqual([]);
    const asset = f.editor.repo.work.assets.find((a) => a.kind === 'audio');
    if (!asset) throw Error('缺少归档原声');
    expect(readFileSync(join(f.directory, asset.location.path)).equals(bytes)).toBe(true);
    expect(f.editor.repo.index.assetReferences(asset.id).sort()).toEqual(['movie', 'other']);
    const replace = (id: string, mode?: string) =>
      f.edit([
        { type: 'add_take', clipId: 'movie', take: take(id, mode) },
        { type: 'switch_take', clipId: 'movie', takeId: id },
      ]);
    const off = await replace('silent', 'off');
    expect(await f.status('movie')).toBe('on');
    f.editor.review(off.card.cardId, 'accept');
    expect(await f.status('movie')).toBe('off');
    const restore = await replace('restore');
    f.editor.command({ type: 'lock_clip', clipId: 'movie' });
    expect(() => f.editor.review(restore.card.cardId, 'accept')).toThrow('定稿锁');
    f.editor.command({ type: 'unlock_clip', clipId: 'movie' });
    f.editor.review(restore.card.cardId, 'accept');
    expect(await f.status('movie')).toBe('on');
    expect(f.editor.repo.work.assets).toHaveLength(2);
    expect(spy).toHaveBeenCalledTimes(1);
    rmSync(join(f.directory, asset.location.path));
    const preflight = await runExportPreflight(f.editor.repo.work, f.directory);
    expect(preflight.issues).toContainEqual(
      expect.objectContaining({ category: 'missing_asset', targetId: asset.id }),
    );
  } finally {
    f.close();
  }
});

it.each([
  [new extract.VideoWithoutAudioError(), '该视频没有音轨'],
  [
    new MediaAnalysisError('UNSUPPORTED_CODEC', '不支持', { codec: 'opus' }),
    '原声没有保留：该音频编码（opus）当前无法解码',
  ],
  [new Error('EACCES: /private/secret'), '原声没有保留：视频原声音轨解码失败'],
] as const)('无法保留声音时仍可制卡，回执说明原因，不泄露路径 %s', async (error, message) => {
  const f = setup();
  vi.spyOn(extract, 'extractVideoVoice').mockRejectedValue(error);
  try {
    const result = await f.edit([add('movie', 'on')]);
    expect(result.originalAudioWarnings).toEqual([{ assetId: 'v', message }]);
    expect(JSON.stringify(buildCompactMcpToolResult(result))).toContain(message);
    f.editor.review(result.card.cardId, 'accept');
    expect(await f.status('movie')).toBe('none');
    expect(f.editor.repo.work.assets).toHaveLength(1);
  } finally {
    f.close();
  }
});

it('分镜草稿中同一视频的两次取段和底乐共同试看并归档', async () => {
  const f = setup();
  const spy = vi.spyOn(extract, 'extractVideoVoice').mockResolvedValue(wav);
  try {
    const { card } = VideoToolSchemas.edit_timeline.output.options[0].parse(
      await f.call('edit_timeline', {
        summary: '分镜',
        ops: [
          ...[0, 0.5].map((inSec) => ({
            op: 'place_media',
            assetId: 'v',
            title: '镜头',
            inSec,
            outSec: inSec + 1.5,
            keepAudio: true,
          })),
          { op: 'set_audio', bgm: { presetId: 'minimal_focus', loopToEnd: true } },
        ],
      }),
    );
    expect(spy).toHaveBeenCalledTimes(1);
    expect(cardAudioIds(card).size).toBe(2);
    expect(f.editor.previewCard(card.cardId).work.assets).toHaveLength(3);
    f.editor.review(card.cardId, 'accept');
    const { work } = f.editor.repo;
    expect(work.assets).toHaveLength(3);
    for (const asset of work.assets)
      expect(existsSync(join(f.directory, asset.location.path))).toBe(true);
    for (const clip of work.tracks[0]?.clips ?? []) expect(await f.status(clip.id)).toBe('on');
  } finally {
    f.close();
  }
});

it.skipIf(!testFfmpeg).each([true, false])(
  '插件视频有音轨 %s，入轨和原位替换均按真实音轨制卡',
  async (withAudio) => {
    const f = setup();
    try {
      makeAnalysisVideo(f.file, withAudio);
      const imported = VideoToolSchemas.inspect_media.output.parse(
        await f.call('inspect_media', {
          importFrom: { source: 'plugin', pluginId: 'test', itemId: 'item' },
        }),
      );
      if (!('deduplicated' in imported)) throw Error('缺少插件素材');
      const place = async (op: object) =>
        VideoToolSchemas.edit_timeline.output.options[0].parse(
          await f.call('edit_timeline', { ops: [op] }),
        );
      const first = await place({
        op: 'place_media',
        assetId: imported.assetId,
        atSec: 0,
        durationSec: 2,
        keepAudio: true,
      });
      const clipId = first.createdClipIds?.[0];
      if (!clipId) throw Error('未制卡');
      f.editor.review(first.card.cardId, 'accept');
      const second = await place({ op: 'update_clip', clipId, keepAudio: true });
      f.editor.review(second.card.cardId, 'accept');
      for (const result of [first, second]) {
        expect(result.originalAudioWarnings?.[0]?.message).toBe(
          withAudio ? undefined : '该视频没有音轨',
        );
      }
      expect(await f.status(clipId)).toBe(withAudio ? 'on' : 'none');
      const extractSpy = vi.spyOn(extract, 'extractVideoVoice');
      const muted = await place({ op: 'update_clip', clipId, keepAudio: false });
      expect(extractSpy).not.toHaveBeenCalled();
      expect(muted.originalAudioWarnings?.[0]?.message).toBe(
        withAudio ? undefined : '该视频没有音轨',
      );
      f.editor.review(muted.card.cardId, 'accept');
      expect(await f.status(clipId)).toBe(withAudio ? 'off' : 'none');
    } finally {
      f.close();
    }
  },
);

it('含原声修改卡能在接受前调节片段时长，仍只持有本卡的草稿', async () => {
  const f = setup();
  vi.spyOn(extract, 'extractVideoVoice').mockResolvedValue(wav);
  try {
    const { card } = await f.proposeTunable({
      summary: '放置视频',
      commands: [add('movie')],
      tunableParams: [
        {
          kind: 'slider',
          id: 'length',
          label: '时长',
          commandIndex: 0,
          fieldPath: ['clip', 'range', 'endTick'],
          value: 120000,
          min: 60000,
          max: 120000,
          step: 1000,
        },
      ],
    });
    f.editor.tune(card.cardId, 'length', 90000);
    expect(f.editor.previewCard(card.cardId).work.tracks[0]?.clips[0]?.range.endTick).toBe(90000);
    f.editor.review(card.cardId, 'accept');
    expect(f.pending()).toEqual([]);
    expect(await f.status('movie')).toBe('on');
  } finally {
    f.close();
  }
});

it('并发放置同一原片只抽一次，取消一方不会让另一张卡丢声', async () => {
  const f = setup();
  const spy = vi.spyOn(extract, 'extractVideoVoice').mockResolvedValue(wav);
  try {
    const abort = new AbortController();
    const first = f.call(
      'edit_timeline',
      { summary: '放置视频', commands: [add('a')] },
      abort.signal,
    );
    const second = f.edit([add('b')]);
    abort.abort();
    await expect(first).rejects.toThrow();
    const { card } = await second;
    expect(spy).toHaveBeenCalledTimes(1);
    expect(f.pending()).toHaveLength(1);
    f.editor.review(card.cardId, 'accept');
    expect(await f.status('b')).toBe('on');
  } finally {
    f.close();
  }
});

it('整片接受时同一段视频的两张卡共用未落盘原声，仍逐卡校验并回收两份草稿', async () => {
  const f = setup();
  vi.spyOn(extract, 'extractVideoVoice').mockResolvedValue(wav);
  try {
    const place = async (id: string, trackId: string) =>
      VideoToolSchemas.edit_timeline.output.options[0].parse(
        await f.call('edit_timeline', {
          plan: '原声',
          summary: id,
          commands: [{ ...add(id), trackId }],
        }),
      ).card;
    const a = await place('first', 'main');
    const b = await place('second', 'overlay');
    if (!a.plan) throw Error('缺少方案');
    expect(b.plan?.dependsOn).toEqual([a.cardId]);
    const [id] = cardAudioIds(a);
    if (!id) throw Error('没有原声');
    const ids = [a.cardId, b.cardId];
    f.editor.reviewPlan(a.plan.id, 'preview', ids);
    expect(f.editor.readPreviewVoice(id).equals(bytes)).toBe(true);
    const { resolvePreviewAudio } = f.editor.previewCard(b.cardId);
    expect(resolvePreviewAudio(id)).toContain(id);
    expect(f.pending()).toHaveLength(2);
    const member = f.editor
      .reviewSession()
      .messages.flatMap((m) => m.items)
      .find((i) => i.kind === 'modification' && i.card.cardId === a.cardId);
    if (member?.kind !== 'modification') throw Error('缺少待审卡');
    f.editor.reviewPlan(a.plan.id, 'accept', ids, member.card.reviewVersion);
    expect(() => resolvePreviewAudio(id)).toThrow();
    expect(f.pending()).toEqual([]);
    const asset = f.editor.repo.work.assets.find((a) => a.kind === 'audio');
    if (!asset) throw Error('原声未归档');
    expect(f.editor.repo.index.assetReferences(asset.id).sort()).toEqual(['first', 'second']);
  } finally {
    f.close();
  }
});

it('方案前卡受锁，后卡不抽取视频原声', async () => {
  const f = setup();
  const spy = vi.spyOn(extract, 'extractVideoVoice').mockResolvedValue(wav);
  try {
    const first = await f.edit([add('first', 'off')]);
    f.editor.review(first.card.cardId, 'accept');
    f.editor.command({ type: 'lock_clip', clipId: 'first' });
    const place = (commands: unknown[]) =>
      f.call('edit_timeline', { plan: '原声', summary: '编辑', commands });
    const locked = VideoToolSchemas.edit_timeline.output.options[0].parse(
      await place([{ type: 'remove_clip', clipId: 'first' }]),
    );
    expect(locked.card.status).toBe('blocked_by_lock');
    await expect(place([{ ...add('next'), trackId: 'overlay' }])).rejects.toThrow('定稿');
    expect(spy).not.toHaveBeenCalled();
  } finally {
    f.close();
  }
});

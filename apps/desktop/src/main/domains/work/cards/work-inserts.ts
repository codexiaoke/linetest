import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  AssetRecordSchema,
  BGM_PRESET_CATALOG,
  ClipSchema,
  NarrationPayloadSchema,
  type AssetRecord,
  type DesktopRequest,
  type WorkCommand,
} from '@linetest/contracts';
import { workPath } from '../../../infra/acp-policy.js';
import { createFileAtomic } from '../../../infra/atomic-fs.js';
import {
  VOICE_RECORDING_PLACEHOLDER,
  availableAudioTrack,
  narrationCommands,
  retimeNarration,
  synthesizeBgmPreset,
  synthesizeSfxPreset,
} from '../../speech/index.js';
import { sha256 } from '../../../infra/media/scene-files.js';
import { cleanNarrationWav } from '../../../infra/media/wav.js';
import type { WorkEditor } from '../editor/work-editor.js';
import { insertSceneTemplate, nextAvailableStartTick } from './work-insert-scene.js';

/** 宿主归档路径同时用于区分底乐、音效与已有专用对齐流程的口播。 */
export const BGM_ASSET_PREFIX = 'assets/bgm-';
export const SFX_ASSET_PREFIX = 'assets/sfx-';
export const VOICE_RECORDING_PREFIX = 'assets/voice-rec-';
/** 新录音未填写文案时的占位文字，口播对齐可用识别稿替换。 */
export { VOICE_RECORDING_PLACEHOLDER, insertSceneTemplate };

const maxRecordingBytes = 50 * 1024 * 1024;
const base64Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** 在分配缓冲前校验编码与精确字节上限；禁止解码器忽略无效字符或多余数据。 */
function decodeVoiceWav(value: string) {
  if (value.length > 4 * Math.ceil(maxRecordingBytes / 3)) throw new Error('录音不能超过 50 MiB');
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  if (value.length % 4 !== 0 || /[^A-Za-z0-9+/]/u.test(value.slice(0, value.length - padding)))
    throw new Error('录音 Base64 编码无效');
  if ((value.length / 4) * 3 - padding > maxRecordingBytes) throw new Error('录音不能超过 50 MiB');
  if (
    padding &&
    base64Alphabet.indexOf(value.charAt(value.length - padding - 1)) & (padding === 2 ? 15 : 3)
  )
    throw new Error('录音 Base64 填充位无效');
  return cleanNarrationWav(Buffer.from(value, 'base64'));
}

interface CommitAudioInput {
  readonly wav: Uint8Array;
  readonly digest: string;
  readonly durationTicks: number;
  readonly relativePath: string;
  readonly placement: (assetId: string) => WorkCommand[];
}

/** 自录口播按指纹复用登记，归档与入轨共用一次提交和撤销。 */
function commitAudio(editor: WorkEditor, input: CommitAudioInput) {
  const { wav, digest, durationTicks, relativePath, placement } = input;
  const { repo } = editor;
  const before = repo.work;
  const existing = before.assets.find((asset) => asset.sha256 === digest);
  if (existing && existing.kind !== 'audio') throw new Error('录音指纹与非音频素材冲突');
  if (
    existing &&
    (existing.location.kind !== 'archived' || existing.location.path !== relativePath)
  ) {
    editor.command(placement(existing.id));
    return existing.id;
  }
  const path = workPath(repo.directory, relativePath);
  const asset: AssetRecord = existing ?? {
    id: randomUUID(),
    kind: 'audio',
    durationTicks,
    sha256: digest,
    licenseStatus: 'owned',
    location: { kind: 'archived', path: relativePath },
  };
  const commands = placement(asset.id);
  if (!existing) commands.unshift({ type: 'register_asset', asset });
  let created = false;
  try {
    editor.command(commands, () => {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat) {
        if (!stat.isFile() || stat.nlink !== 1 || sha256(readFileSync(path)) !== digest)
          throw new Error('音频归档路径已被其他内容占用：' + asset.location.path);
        return;
      }
      mkdirSync(dirname(path), { recursive: true });
      createFileAtomic(workPath(repo.directory, asset.location.path), wav);
      created = true;
    });
  } catch (error) {
    // 清单未提交时回收本次新文件；成功后保留原件，供撤销与重做继续引用。
    if (created && repo.work === before) unlinkSync(path);
    throw error;
  }
  return asset.id;
}

/** 请求卡只归档口播，复用同一套 WAV 校验、指纹去重与提交失败清理，不生成轨道或片段。 */
export function saveRecordedVoiceAsset(editor: WorkEditor, wavBase64: string) {
  const { wav, durationTicks } = decodeVoiceWav(wavBase64);
  const digest = sha256(wav);
  const assetId = commitAudio(editor, {
    wav,
    digest,
    durationTicks,
    relativePath: `${VOICE_RECORDING_PREFIX}${digest.slice(0, 12)}.wav`,
    placement: () => [],
  });
  return { assetId, durationTicks };
}

interface RecordedVoicePlacementContext {
  readonly editor: WorkEditor;
  readonly req: Extract<DesktopRequest, { type: 'save_recorded_voice' }>;
  readonly track: WorkEditor['repo']['work']['tracks'][number] | undefined;
  readonly trackId: string;
  readonly clipId: string;
  readonly durationTicks: number;
  readonly range: { startTick: number; endTick: number };
}

function buildRecordedVoiceCommands(
  ctx: RecordedVoicePlacementContext,
  assetId: string,
): WorkCommand[] {
  const { editor, req, track, trackId, clipId, durationTicks, range } = ctx;
  const clip = track?.clips.find(({ id }) => id === req.clipId);
  if (clip) {
    if (clip.locks.locked || clip.locks.elementIds.length)
      throw new Error('旁白已定稿，无法绑定录音');
    const old = clip.takes.find(({ id }) => id === clip.activeTakeId)?.payload;
    if (old?.kind !== 'narration') throw new Error('请选择人声轨上的旁白片段');
    const take = {
      id: randomUUID(),
      label: '自录口播',
      payload: NarrationPayloadSchema.parse({
        ...old,
        assetId,
        sourceRange: undefined,
        words: old.words.filter(({ endTick }) => endTick <= durationTicks),
      }),
    };
    const retime = retimeNarration({
      editor,
      clip,
      replacement: take,
      durationTicks,
      options: { retimeStrategy: 'ripple' },
    });
    return narrationCommands(clip, take, retime);
  }
  const text = req.text?.trim() || VOICE_RECORDING_PLACEHOLDER;
  const commands: WorkCommand[] = [];
  if (!track)
    commands.push({ type: 'add_track', track: { id: trackId, kind: 'voice', title: '人声' } });
  commands.push({
    type: 'add_clip',
    trackId,
    clip: ClipSchema.parse({
      id: clipId,
      title: text,
      activeTakeId: 'original',
      range,
      takes: [
        {
          id: 'original',
          label: '自录口播',
          payload: { kind: 'narration', text, assetId, words: [] },
        },
      ],
    }),
  });
  return commands;
}

/** 归档自录口播并入轨：绑定到已有旁白片段时保留仍匹配的词锚并按 ripple 重排，否则新建人声片段。 */
export function saveRecordedVoiceClip(
  editor: WorkEditor,
  req: Extract<DesktopRequest, { type: 'save_recorded_voice' }>,
) {
  const { work } = editor.repo;
  const { wav, durationTicks } = decodeVoiceWav(req.wavBase64);
  const digest = sha256(wav);
  const requestedTrack = work.tracks.find((item) =>
    req.clipId ? item.clips.some(({ id }) => id === req.clipId) : item.id === req.trackId,
  );
  if ((req.trackId || req.clipId) && requestedTrack?.kind !== 'voice')
    throw new Error('请选择人声轨或旁白片段');
  const range = { startTick: req.startTick, endTick: req.startTick + durationTicks };
  const track = req.clipId
    ? requestedTrack
    : availableAudioTrack({
        work,
        clips: editor.domain.resolve(work).clips,
        kind: 'voice',
        range,
        preferredId: req.trackId,
      });
  const trackId = track?.id ?? randomUUID();
  const clipId = req.clipId ?? randomUUID();
  commitAudio(editor, {
    wav,
    digest,
    durationTicks,
    relativePath: `${VOICE_RECORDING_PREFIX}${digest.slice(0, 12)}.wav`,
    placement: (assetId) =>
      buildRecordedVoiceCommands(
        { editor, req, track, trackId, clipId, durationTicks, range },
        assetId,
      ),
  });
  return { clipId };
}

/** 拖入或插入内置氛围底乐；按指纹去重归档 WAV，并自动避让已有音轨片段。 */
export function insertBgmPreset(
  editor: WorkEditor,
  req: Extract<DesktopRequest, { type: 'insert_bgm_preset' }>,
) {
  const { work } = editor.repo;
  if (req.trackId && !work.tracks.some(({ id, kind }) => id === req.trackId && kind === 'audio'))
    throw new Error('找不到目标音频轨道');
  const { wav, durationTicks, sha256: digest } = synthesizeBgmPreset(req.presetId);
  const label = BGM_PRESET_CATALOG.find(({ id }) => id === req.presetId)?.label ?? '背景音乐';
  const startTick = req.startTick ?? 0;
  const loop = req.loopToEnd ?? startTick === 0;
  const timeline = editor.domain.resolve(work);
  const workEndTicks = timeline.clips.reduce((end, clip) => Math.max(end, clip.range.endTick), 0);
  const endTick = loop && workEndTicks > startTick ? workEndTicks : startTick + durationTicks;
  const range = { startTick, endTick };
  const track = availableAudioTrack({
    work,
    clips: timeline.clips,
    kind: 'audio',
    range,
    preferredId: req.trackId,
  });
  const trackId = track?.id ?? randomUUID();
  commitAudio(editor, {
    wav,
    digest,
    durationTicks,
    relativePath: `${BGM_ASSET_PREFIX}${req.presetId}-${digest.slice(0, 12)}.wav`,
    placement: (assetId) => {
      const commands: WorkCommand[] = [];
      if (!track)
        commands.push({
          type: 'add_track',
          track: { id: trackId, kind: 'audio', title: '背景音乐' },
        });
      commands.push({
        type: 'add_clip',
        trackId,
        clip: ClipSchema.parse({
          id: randomUUID(),
          title: label,
          range,
          activeTakeId: 'original',
          takes: [
            {
              id: 'original',
              label,
              payload: {
                kind: 'media',
                assetId,
                stream: 'audio',
                playback: { mode: 'play', speed: 1, reverse: false, loop },
              },
            },
          ],
        }),
      });
      return commands;
    },
  });
}

function resolveSfxTrack(
  tracks: WorkEditor['repo']['work']['tracks'],
  requestedTrackId: string | undefined,
) {
  const existingTrack = requestedTrackId
    ? tracks.find((t) => t.id === requestedTrackId)
    : tracks.find((t) => t.kind === 'audio');
  if (requestedTrackId && (!existingTrack || existingTrack.kind !== 'audio'))
    throw new Error('找不到目标音频轨道');
  return existingTrack;
}

/** 拖入内置微音效：相同指纹复用已登记素材，缺省音频轨时新建音效轨，被占用时顺延到空位。 */
export function insertSfxPreset(
  editor: WorkEditor,
  req: Extract<DesktopRequest, { type: 'insert_sfx' }>,
) {
  const { repo } = editor;
  const before = repo.work;
  const { meta, wav, durationTicks, sha256: digest } = synthesizeSfxPreset(req.sfxId);
  const existingTrack = resolveSfxTrack(before.tracks, req.trackId);
  const trackId = existingTrack?.id ?? 'track-sfx-' + randomUUID().slice(0, 8);
  const commands: WorkCommand[] = [];
  if (!existingTrack) {
    commands.push({
      type: 'add_track',
      track: { id: trackId, kind: 'audio', title: '音效轨' },
    });
  }
  const existingAsset = before.assets.find(
    (asset) => asset.kind === 'audio' && asset.sha256 === digest,
  );
  const assetId = existingAsset?.id ?? 'sfx-' + meta.id + '-' + digest.slice(0, 8);
  const relativePath = SFX_ASSET_PREFIX + meta.id + '-' + digest.slice(0, 8) + '.wav';
  const needsWrite = !existingAsset;
  if (needsWrite) {
    commands.push({
      type: 'register_asset',
      asset: AssetRecordSchema.parse({
        id: assetId,
        kind: 'audio',
        sha256: digest,
        durationTicks,
        location: { kind: 'archived', path: relativePath },
        licenseStatus: 'owned',
      }),
    });
  }
  const startTick = existingTrack
    ? nextAvailableStartTick(editor, before, existingTrack.id, {
        startTick: req.startTick,
        durationTicks,
      })
    : req.startTick;
  const clip = ClipSchema.parse({
    id: randomUUID(),
    title: '音效 · ' + meta.label,
    range: { startTick, endTick: startTick + durationTicks },
    activeTakeId: 'original',
    takes: [
      { id: 'original', label: meta.label, payload: { kind: 'media', assetId, stream: 'audio' } },
    ],
  });
  commands.push({ type: 'add_clip', trackId, clip });
  const fullPath = workPath(repo.directory, relativePath);
  let written = false;
  try {
    editor.command(commands, () => {
      if (!needsWrite) return;
      mkdirSync(dirname(fullPath), { recursive: true });
      createFileAtomic(fullPath, wav);
      written = true;
    });
  } catch (error) {
    if (written && repo.work === before) unlinkSync(fullPath);
    throw error;
  }
}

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
import { workPath } from './acp-policy.js';
import { createFileAtomic } from './atomic-fs.js';
import { availableAudioTrack } from './audio-track-planning.js';
import { synthesizeBgmPreset } from './bgm-synth.js';
import { transpileCustomSceneSource } from './custom-scene-compiler.js';
import { buildSceneTemplate } from './scene-templates.js';
import { sha256 } from './scene-files.js';
import { synthesizeSfxPreset } from './sfx-synth.js';
import { narrationCommands, retimeNarration } from './tts-service.js';
import { cleanNarrationWav } from './wav.js';
import type { WorkEditor } from './work-editor.js';

/** 宿主归档路径同时用于区分底乐、音效与已有专用对齐流程的口播。 */
export const BGM_ASSET_PREFIX = 'assets/bgm-';
export const SFX_ASSET_PREFIX = 'assets/sfx-';
export const VOICE_RECORDING_PREFIX = 'assets/voice-rec-';
/** 新录音未填写文案时的占位文字，口播对齐可用识别稿替换。 */
export const VOICE_RECORDING_PLACEHOLDER = '自录口播';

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

/** 自录口播按指纹复用登记，归档与入轨共用一次提交和撤销。 */
function commitAudio(
  editor: WorkEditor,
  wav: Uint8Array,
  digest: string,
  durationTicks: number,
  relativePath: string,
  placement: (assetId: string) => WorkCommand[],
) {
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
  const assetId = commitAudio(
    editor,
    wav,
    digest,
    durationTicks,
    `${VOICE_RECORDING_PREFIX}${digest.slice(0, 12)}.wav`,
    () => [],
  );
  return { assetId, durationTicks };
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
    : availableAudioTrack(work, editor.domain.resolve(work).clips, 'voice', range, req.trackId);
  const trackId = track?.id ?? randomUUID();
  const clipId = req.clipId ?? randomUUID();
  commitAudio(
    editor,
    wav,
    digest,
    durationTicks,
    `${VOICE_RECORDING_PREFIX}${digest.slice(0, 12)}.wav`,
    (assetId) => {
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
        const retime = retimeNarration(editor, clip, take, durationTicks, {
          retimeStrategy: 'ripple',
        });
        return narrationCommands(clip, take, retime);
      }
      const text = req.text?.trim() || VOICE_RECORDING_PLACEHOLDER;
      const commands: WorkCommand[] = [];
      if (!track)
        commands.push({
          type: 'add_track',
          track: { id: trackId, kind: 'voice', title: '人声' },
        });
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
    },
  );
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
  const track = availableAudioTrack(work, timeline.clips, 'audio', range, req.trackId);
  const trackId = track?.id ?? randomUUID();
  commitAudio(
    editor,
    wav,
    digest,
    durationTicks,
    `${BGM_ASSET_PREFIX}${req.presetId}-${digest.slice(0, 12)}.wav`,
    (assetId) => {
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
  );
}

/** 拖入内置透明包装、原理或舞台模板：原子写入 scenes/ 源码并插入时间轴。 */
export function insertSceneTemplate(
  editor: WorkEditor,
  req: Extract<DesktopRequest, { type: 'insert_scene_template' }>,
) {
  const { repo } = editor;
  const before = repo.work;
  const { meta, code, defaultProps } = buildSceneTemplate(req.templateId);
  const preferredKind = meta.category === 'overlay' ? 'overlay' : 'main';
  const commands: WorkCommand[] = [];
  let targetTrackId: string;
  let startTick = req.startTick;

  if (req.newTrack) {
    const newId = 'track-' + randomUUID().slice(0, 8);
    const kind = 'overlay' as const;
    const count = before.tracks.filter((t) => t.kind === kind).length + 1;
    const lastIdx = before.tracks.map((t) => t.kind).lastIndexOf(kind);
    commands.push({
      type: 'add_track',
      track: { id: newId, kind, title: '叠加 ' + count },
      index: lastIdx >= 0 ? lastIdx + 1 : before.tracks.length,
    });
    targetTrackId = newId;
  } else {
    const track = req.trackId
      ? before.tracks.find((t) => t.id === req.trackId)
      : (before.tracks.find((t) => t.kind === preferredKind) ??
        before.tracks.find((t) => t.kind === 'main'));
    if (!track) throw new Error('找不到目标轨道');
    targetTrackId = track.id;
    const occupied = editor.domain
      .resolve(before)
      .clips.filter((c) => c.trackId === track.id)
      .sort((a, b) => a.range.startTick - b.range.startTick);
    for (const { range } of occupied) {
      if (startTick + meta.durationTicks <= range.startTick) break;
      startTick = Math.max(startTick, range.endTick);
    }
  }

  const id = randomUUID();
  const relativePath = 'scenes/' + meta.id + '-' + id.slice(0, 13) + '.ts';
  const fullPath = workPath(repo.directory, relativePath);
  transpileCustomSceneSource(code, relativePath, meta.runtime);
  const clip = ClipSchema.parse({
    id,
    title: meta.label,
    range: { startTick, endTick: startTick + meta.durationTicks },
    activeTakeId: 'original',
    takes: [
      {
        id: 'original',
        label: meta.label,
        payload: {
          kind: 'custom_scene',
          path: relativePath,
          runtime: meta.runtime,
          templateId: meta.id,
          props: defaultProps,
        },
      },
    ],
  });
  commands.push({ type: 'add_clip', trackId: targetTrackId, clip });
  let created = false;
  try {
    editor.command(commands, () => {
      mkdirSync(dirname(fullPath), { recursive: true });
      createFileAtomic(fullPath, code);
      created = true;
    });
  } catch (error) {
    if (created && repo.work === before) unlinkSync(fullPath);
    throw error;
  }
}

/** 拖入内置微音效：相同指纹复用已登记素材，缺省音频轨时新建音效轨，被占用时顺延到空位。 */
export function insertSfxPreset(
  editor: WorkEditor,
  req: Extract<DesktopRequest, { type: 'insert_sfx' }>,
) {
  const { repo } = editor;
  const before = repo.work;
  const { meta, wav, durationTicks, sha256: digest } = synthesizeSfxPreset(req.sfxId);
  const existingTrack = req.trackId
    ? before.tracks.find((t) => t.id === req.trackId)
    : before.tracks.find((t) => t.kind === 'audio');
  if (req.trackId && (!existingTrack || existingTrack.kind !== 'audio')) {
    throw new Error('找不到目标音频轨道');
  }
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
  let needsWrite = false;
  if (!existingAsset) {
    const asset = AssetRecordSchema.parse({
      id: assetId,
      kind: 'audio',
      sha256: digest,
      durationTicks,
      location: { kind: 'archived', path: relativePath },
      licenseStatus: 'owned',
    });
    commands.push({ type: 'register_asset', asset });
    needsWrite = true;
  }
  let startTick = req.startTick;
  if (existingTrack) {
    const occupied = editor.domain
      .resolve(before)
      .clips.filter((c) => c.trackId === existingTrack.id)
      .sort((a, b) => a.range.startTick - b.range.startTick);
    for (const { range } of occupied) {
      if (startTick + durationTicks <= range.startTick) break;
      startTick = Math.max(startTick, range.endTick);
    }
  }
  const clip = ClipSchema.parse({
    id: randomUUID(),
    title: '音效 · ' + meta.label,
    range: { startTick, endTick: startTick + durationTicks },
    activeTakeId: 'original',
    takes: [
      {
        id: 'original',
        label: meta.label,
        payload: { kind: 'media', assetId, stream: 'audio' },
      },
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

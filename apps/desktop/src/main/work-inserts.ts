import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  AssetRecordSchema,
  BGM_PRESET_CATALOG,
  ClipSchema,
  createMediaClip,
  mediaTrackKind,
  NarrationPayloadSchema,
  type AssetRecord,
  type DesktopRequest,
  type ProposedCommand,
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

/*
 * 工作台直接落轨的插入操作（创作者在界面上点选触发，不经修改卡）：内置底乐、音效、场景模板、
 * 自录口播与生成素材入轨。需要落盘的文件在 editor.command 的提交回调内原子创建，
 * 清单提交失败时回收本次新文件；提交成功后保留原件，供撤销与重做继续引用。
 */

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

/** 内置音乐和自录口播按指纹复用登记，归档与入轨共用一次提交和撤销。 */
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

export function insertBgmPreset(
  editor: WorkEditor,
  req: Extract<DesktopRequest, { type: 'insert_bgm_preset' }>,
) {
  const { work } = editor.repo;
  if (req.trackId && !work.tracks.some(({ id, kind }) => id === req.trackId && kind === 'audio'))
    throw new Error('找不到目标音频轨道');
  const { wav, durationTicks, sha256: digest } = synthesizeBgmPreset(req.presetId);
  const label = BGM_PRESET_CATALOG.find(({ id }) => id === req.presetId)?.label ?? '背景音乐';
  const loop = req.loopToEnd !== false;
  const timeline = editor.domain.resolve(work);
  const workEndTicks = timeline.clips.reduce((end, clip) => Math.max(end, clip.range.endTick), 0);
  const range = { startTick: 0, endTick: (loop && workEndTicks) || durationTicks };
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

/** 生成素材入轨命令：指定片段时作为新候选，否则追加到同类轨道末尾或新建轨道。 */
export function generatedMediaCommands(
  editor: WorkEditor,
  asset: AssetRecord,
  clipId?: string,
): ProposedCommand[] {
  const { work } = editor.repo;
  const trackKind = mediaTrackKind(asset.kind);
  if (!trackKind) throw new Error('生成素材类型不可入轨');
  const track = work.tracks.find((item) =>
    clipId ? item.clips.some((clip) => clip.id === clipId) : item.kind === trackKind,
  );
  if (clipId && (!track || track.kind === 'audio' || track.kind === 'voice'))
    throw new Error('生成图片需要目标画面片段');
  const startTick = track
    ? editor.domain
        .resolve(work)
        .clips.reduce(
          (end, clip) => (clip.trackId === track.id ? Math.max(end, clip.range.endTick) : end),
          0,
        )
    : 0;
  const clip = createMediaClip(asset, '生成素材', startTick, randomUUID(), randomUUID());
  const take = clip.takes[0];
  if (clipId && take) return [{ type: 'add_take', clipId, take }];
  if (track) return [{ type: 'add_clip', trackId: track.id, clip }];
  const trackId = randomUUID();
  return [
    { type: 'add_track', track: { id: trackId, kind: trackKind, title: '生成素材' } },
    { type: 'add_clip', trackId, clip },
  ];
}

/** 在目标轨道空位插入模板。透明包装缺省优先使用叠加轨，缺轨时回退主画轨。 */
export function insertSceneTemplate(
  editor: WorkEditor,
  req: Extract<DesktopRequest, { type: 'insert_scene_template' }>,
) {
  const { repo } = editor;
  const before = repo.work;
  const { meta, code, defaultProps } = buildSceneTemplate(req.templateId);
  const preferredKind = meta.category === 'overlay' ? 'overlay' : 'main';
  const track = req.trackId
    ? before.tracks.find((t) => t.id === req.trackId)
    : (before.tracks.find((t) => t.kind === preferredKind) ??
      before.tracks.find((t) => t.kind === 'main'));
  if (!track) throw new Error('找不到目标轨道');
  // 以调用方落点为起点。若轨道已变化，顺延到本轨首个能容纳整段的空位。
  let startTick = req.startTick;
  const occupied = editor.domain
    .resolve(before)
    .clips.filter((c) => c.trackId === track.id)
    .sort((a, b) => a.range.startTick - b.range.startTick);
  for (const { range } of occupied) {
    if (startTick + meta.durationTicks <= range.startTick) break;
    startTick = Math.max(startTick, range.endTick);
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
  let created = false;
  try {
    editor.command([{ type: 'add_clip', trackId: track.id, clip }], () => {
      mkdirSync(dirname(fullPath), { recursive: true });
      createFileAtomic(fullPath, code);
      created = true;
    });
  } catch (error) {
    // 清单提交失败时移除本次新文件；提交成功后的撤销保留源码，以供重做。
    if (created && repo.work === before) unlinkSync(workPath(repo.directory, relativePath));
    throw error;
  }
}

/** 插入内置音效；相同指纹复用已登记素材，缺省音频轨时新建音效轨，被占用时顺延到空位。 */
export function insertSfxPreset(
  editor: WorkEditor,
  req: Extract<DesktopRequest, { type: 'insert_sfx' }>,
) {
  const { repo } = editor;
  const before = repo.work;
  const { meta, wav, durationTicks, sha256 } = synthesizeSfxPreset(req.sfxId);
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
  // 相同指纹的内置音效复用已登记素材，避免重复落盘多份一致 WAV。
  const existingAsset = before.assets.find(
    (asset) => asset.kind === 'audio' && asset.sha256 === sha256,
  );
  const assetId = existingAsset?.id ?? 'sfx-' + meta.id + '-' + sha256.slice(0, 8);
  const relativePath = SFX_ASSET_PREFIX + meta.id + '-' + sha256.slice(0, 8) + '.wav';
  let needsWrite = false;
  if (!existingAsset) {
    const asset = AssetRecordSchema.parse({
      id: assetId,
      kind: 'audio',
      sha256,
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

import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  ClipSchema,
  NarrationPayloadSchema,
  type AssetRecord,
  type DesktopRequest,
  type WorkCommand,
} from '@linetest/contracts';
import { workPath } from './acp-policy.js';
import { createFileAtomic } from './atomic-fs.js';
import { availableAudioTrack } from './audio-track-planning.js';
import { sha256 } from './scene-files.js';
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

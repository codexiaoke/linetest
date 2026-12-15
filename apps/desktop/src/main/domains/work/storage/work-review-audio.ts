import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  unlinkSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import {
  ChatMessageSchema,
  WorkDocumentSchema,
  WorkSnapshotEntrySchema,
  type ChatMessage,
  type ModificationCard,
  type WorkDocument,
} from '@linetest/contracts';
import { workPath } from '../../../infra/acp-policy.js';
import { pendingAudioPath } from '../../../infra/media/draft-audio.js';
import {
  SceneFileIdentitySchema,
  fileIdentitySchema,
  frozenSceneSchema,
  hasPublishedScenes,
  matchesFile,
  promotionSchema,
  publishedName,
  sha256,
} from '../../../infra/media/scene-files.js';

const WORK_DIRECTORIES = [
  'scenes/.staging',
  'assets/captures',
  'assets/generated',
  'snapshots',
  'exports',
] as const;

export function prepareWorkDirectories(root: string) {
  for (const name of WORK_DIRECTORIES) mkdirSync(workPath(root, name), { recursive: true });
}

const snapshotSchema = z.strictObject({ entry: WorkSnapshotEntrySchema, work: WorkDocumentSchema });

export function readValidatedSnapshot(directory: string, workId: string, id: string) {
  if (
    !id ||
    id.startsWith('.') ||
    /[<>:"|?*\\/]/.test(id) ||
    Array.from(id).some((c) => c.charCodeAt(0) < 32)
  )
    throw new Error('快照标识无效');
  const value = snapshotSchema.parse(
    JSON.parse(readFileSync(workPath(directory, 'snapshots/' + id + '.json'), 'utf8')),
  );
  if (value.entry.id !== id || value.work.metadata.id !== workId)
    throw new Error('历史版本与作品不匹配');
  return value;
}

// 恢复日志也只能指向宿主按摘要派生的三类正式 WAV，不能把任意相对路径变成清理目标。
const archiveSchema = fileIdentitySchema
  .extend({
    name: z.string(),
    sha256: z.hash('sha256'),
    created: z.boolean(),
    size: z.int().nonnegative(),
  })
  .refine((file) =>
    [
      'assets/tts-' + file.sha256.slice(0, 12) + '.wav',
      'assets/voice-extract-' + file.sha256.slice(0, 12) + '.wav',
      'assets/generated/audio-package-' + file.sha256 + '.wav',
    ].includes(file.name),
  );
export type AudioArchive = z.infer<typeof archiveSchema>;

/** 从本次预检的卡取草稿 ID。转正后命令可能已换成去重后的正式素材 ID。 */
export interface ReviewAudio {
  archives: AudioArchive[];
  drafts: string[];
}

export const reviewIntentSchema = z.strictObject({
  audio: z
    .strictObject({
      archives: z.array(archiveSchema),
      drafts: z.array(z.string().refine((id) => !!pendingAudioPath(id))),
    })
    .optional(),
  digest: z.hash('sha256'),
  previousDigest: z.hash('sha256').optional(),
  previousManifest: fileIdentitySchema.optional(),
  cardId: z.string().optional(),
  cardIds: z.array(z.string()).optional(),
  messages: z.array(ChatMessageSchema),
  // 新增的撤销记录需要会话归属。旧消息沿用数据库中原有的会话。
  notice: z.strictObject({ message: ChatMessageSchema, conversationId: z.string() }).optional(),
  promote: z.array(promotionSchema),
  discard: z.array(z.union([frozenSceneSchema, SceneFileIdentitySchema])),
});

export type ReviewIntent = z.infer<typeof reviewIntentSchema>;
export type ReviewNotice = ReviewIntent['notice'];

export interface WorkSaveOptions {
  readonly messages?: ChatMessage[] | undefined;
  readonly card?: ModificationCard | readonly ModificationCard[] | undefined;
  readonly notice?: ReviewNotice;
  readonly audio?: ReviewAudio | undefined;
}

/** 记录独占创建或复用的归档，回滚不动复用文件。 */
export function audioIdentity(
  directory: string,
  name: string,
  digest: string,
  created: boolean,
): AudioArchive {
  const stat = lstatSync(workPath(directory, name), { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n) throw new Error('音频归档必须是独立的普通文件');
  return archiveSchema.parse({
    name,
    sha256: digest,
    created,
    device: String(stat.dev),
    inode: String(stat.ino),
    size: Number(stat.size),
  });
}

// 在同一文件句柄上分块验摘要，避免为大段原声再分配整片缓冲区。
function matchesAudio(path: string, file: AudioArchive) {
  if (!matchesFile(path, file)) return false;
  const fd = openSync(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (
      !stat.isFile() ||
      String(stat.dev) !== file.device ||
      String(stat.ino) !== file.inode ||
      stat.nlink !== 1n ||
      Number(stat.size) !== file.size
    )
      return false;
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(Math.min(file.size, 1024 * 1024));
    for (let offset = 0; offset < file.size;) {
      const count = readSync(fd, buffer, 0, Math.min(file.size - offset, buffer.length), null);
      if (!count) return false;
      hash.update(buffer.subarray(0, count));
      offset += count;
    }
    return (
      hash.digest('hex') === file.sha256 &&
      fstatSync(fd).size === file.size &&
      matchesFile(path, file)
    );
  } finally {
    closeSync(fd);
  }
}

/** 提交前复核全部归档。清单尚未提交时只回收本批创建、物理身份和内容仍一致的文件。 */
export function settleAudio(
  directory: string,
  archives: readonly AudioArchive[],
  rollback: boolean,
) {
  for (const file of archives) {
    if (rollback && !file.created) continue;
    const path = join(workPath(directory, dirname(file.name)), basename(file.name));
    const matches = matchesAudio(path, file);
    if (rollback) {
      if (matches) unlinkSync(path);
    } else if (!matches) throw new Error('音频归档已被替换或内容已变化，请检查文件后重新审阅');
  }
}

/** 判定中断前的审阅意图是否已落盘到作品清单，兼容带旧 inode 与仅带规范摘要的日志。 */
export function isReviewCommitted(
  directory: string,
  manifestDigest: string,
  work: WorkDocument,
  review: ReviewIntent,
): boolean {
  if (review.previousDigest && review.previousManifest) {
    if (manifestDigest !== review.previousDigest && manifestDigest !== review.digest)
      throw new Error('审阅恢复时发现作品清单已被外部更改');
    return (
      manifestDigest === review.digest &&
      (review.digest !== review.previousDigest ||
        !matchesFile(workPath(directory, 'linetest.json'), review.previousManifest))
    );
  }
  // 旧日志只记录规范 JSON 摘要和链接身份，必须同时核对这两项证据。
  if (review.digest !== sha256(JSON.stringify(work))) return false;
  if (hasPublishedScenes(directory, review.promote)) return true;
  // 若清单已引用待转正目标，缺失正式文件是损坏；不可按未提交静默清除日志。
  const names = new Set(review.promote.map((file) => publishedName(file.name)));
  return work.tracks.some((track) =>
    track.clips.some((clip) =>
      clip.takes.some(({ payload }) => payload.kind === 'custom_scene' && names.has(payload.path)),
    ),
  );
}

import { lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { workPath } from '../../../infra/acp-policy.js';
import { createFileAtomic } from '../../../infra/atomic-fs.js';
import { VOICE_EXTRACT_PREFIX, archiveNarrationDraft } from '../../speech/index.js';
import {
  cardAudioIds,
  isDraftNarrationAsset,
  pendingAudioPath,
  voiceExtractDraftId,
} from '../storage/work-index-db.js';
import { audioIdentity, type ReviewAudio } from '../storage/work-repository.js';
import { readExtractFile } from './pending-audio.js';
import type { PreparedAcceptance } from './work-editor-types.js';

export function writePendingAudioDrafts(
  directory: string,
  audioDrafts: ReadonlyMap<string, Buffer>,
): string[] {
  const created: string[] = [];
  for (const [id, bytes] of audioDrafts) {
    const path = pendingAudioPath(id);
    if (!path) throw new Error('待审音频标识不合法');
    if (isDraftNarrationAsset(id) || voiceExtractDraftId.test(id))
      mkdirSync(workPath(directory, '.linetest/pending-audio'), {
        recursive: true,
        mode: 0o700,
      });
    createFileAtomic(workPath(directory, path), bytes);
    created.push(path);
  }
  return created;
}

export function removeAudioFiles(directory: string, paths: Iterable<string>) {
  for (const path of paths) {
    try {
      rmSync(workPath(directory, path), { force: true });
    } catch (error) {
      console.error('清理音频文件失败', error);
    }
  }
}

export function archiveCardAudio(
  directory: string,
  acceptance: PreparedAcceptance,
  archives: ReviewAudio['archives'],
) {
  const { work, step, card, staged } = acceptance;
  const registered = new Set(step.work.assets.map((asset) => asset.id));
  const owned = cardAudioIds(card);
  for (const asset of work.assets) {
    if (registered.has(asset.id)) continue;
    if (
      owned.has(asset.id) &&
      isDraftNarrationAsset(asset.id) &&
      asset.location.kind === 'archived'
    ) {
      const created = archiveNarrationDraft(directory, asset);
      archives.push(audioIdentity(directory, asset.location.path, asset.sha256, created));
    }
    const bytes = staged.get(asset.id);
    if (!bytes) continue;
    const path = asset.location.path;
    const full = workPath(directory, path);
    const stat = lstatSync(full, { throwIfNoEntry: false });
    if (!stat) {
      createFileAtomic(full, bytes);
    } else if (path.startsWith(VOICE_EXTRACT_PREFIX)) {
      readExtractFile(directory, path, asset.sha256);
    } else if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size !== bytes.length ||
      !readFileSync(full).equals(bytes)
    ) {
      throw new Error('正式音频归档已被其他内容占用');
    }
    archives.push(audioIdentity(directory, path, asset.sha256, !stat));
  }
}

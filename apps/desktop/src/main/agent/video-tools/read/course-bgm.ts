import { basename } from 'node:path';
import type { AssetRecord, BgmPresetId, Clip, Track, WorkDocument } from '@linetest/contracts';
import { bgmPresetForDigest } from '../../../domains/speech/index.js';
import { listSiblingCourseEpisodeWorks } from '../../../domains/work/index.js';
import { isMusicClip } from '../music-clip.js';

const MAX_COURSE_BGM_HINTS = 30;

export interface CourseUsedBgmEntry {
  episodeTitle: string;
  presetId?: BgmPresetId;
  title: string;
}

function clipBgmInfo(
  track: Track,
  clip: Clip,
  assets: ReadonlyMap<string, AssetRecord>,
): { presetId?: BgmPresetId; title: string } | undefined {
  const active = clip.takes.find((take) => take.id === clip.activeTakeId);
  if (active?.payload.kind !== 'media' || active.payload.stream !== 'audio') return undefined;
  const asset = assets.get(active.payload.assetId);
  const preset = asset ? bgmPresetForDigest(asset.sha256) : undefined;
  if (!preset && !isMusicClip(track, clip.id)) return undefined;
  const fallbackName = clip.title || (asset ? basename(asset.location.path) : '');
  const title = (preset?.label ?? fallbackName).trim();
  if (!title) return undefined;
  return { ...(preset ? { presetId: preset.id } : {}), title };
}

function episodeBgmEntries(episodeTitle: string, work: WorkDocument): CourseUsedBgmEntry[] {
  const assets = new Map<string, AssetRecord>(work.assets.map((asset) => [asset.id, asset]));
  const seen = new Set<string>();
  const entries: CourseUsedBgmEntry[] = [];
  for (const track of work.tracks) {
    if (track.kind !== 'audio') continue;
    for (const clip of track.clips) {
      const info = clipBgmInfo(track, clip, assets);
      if (!info) continue;
      const dedupeKey = `${info.presetId ?? ''}\0${info.title}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      entries.push({ episodeTitle, ...info });
    }
  }
  return entries;
}

/** 汇总同课程其他课节已使用的底乐清单，供导演在系列课程中主动避重。 */
export function collectCourseUsedBgm(workDirectory: string): CourseUsedBgmEntry[] {
  const results: CourseUsedBgmEntry[] = [];
  for (const sibling of listSiblingCourseEpisodeWorks(workDirectory)) {
    for (const item of episodeBgmEntries(sibling.episodeTitle, sibling.work)) {
      results.push(item);
      if (results.length >= MAX_COURSE_BGM_HINTS) return results;
    }
  }
  return results;
}

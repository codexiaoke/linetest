import type { VideoToolName } from '@linetest/contracts';
import {
  alignMusicOverlap,
  cleanAudioPackageInput,
  isPlainRecord,
  secondsToTicks,
} from './audio-normalize.js';

export { alignMusicOverlap };

type PlainRecord = Record<string, unknown>;

const SKILL_PATH_PATTERN = /^([a-z0-9_-]+)\/(?:references\/)?([^/\\\0]+\.md)$/iu;

function isEmptyRecord(value: unknown): boolean {
  return isPlainRecord(value) && Object.keys(value).length === 0;
}

function stripSafeReferencePrefix(raw: unknown, skillName?: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  let trimmed = raw.trim().replace(/^\.\//, '');
  if (!trimmed || trimmed.toLowerCase() === 'skill.md') return undefined;
  if (skillName && trimmed.startsWith(`${skillName}/`)) {
    trimmed = trimmed.slice(skillName.length + 1);
  }
  if (trimmed.startsWith('references/')) trimmed = trimmed.slice('references/'.length);
  if (/^[a-z0-9_-]+$/iu.test(trimmed)) trimmed += '.md';
  return trimmed;
}

function normalizeSkillPair(entry: PlainRecord): PlainRecord {
  const next = { ...entry };
  const skillName = typeof next.name === 'string' ? next.name.trim() : undefined;
  if (typeof next.file === 'string') {
    const normalized = stripSafeReferencePrefix(next.file, skillName);
    if (normalized === undefined) delete next.file;
    else next.file = normalized;
  }
  if (skillName && next.file === undefined) {
    const match = SKILL_PATH_PATTERN.exec(skillName);
    if (match?.[1] && match[2]) {
      next.name = match[1];
      next.file = match[2];
    }
  }
  return next;
}

function cleanReadSkillInput(record: PlainRecord): PlainRecord {
  if (Array.isArray(record.items)) {
    return {
      ...record,
      items: record.items.map((item) => (isPlainRecord(item) ? normalizeSkillPair(item) : item)),
    };
  }
  return normalizeSkillPair(record);
}

function cleanNarrationInput(record: PlainRecord): PlainRecord {
  const cleaned = { ...record };
  if (cleaned.mode === 'synthesize') {
    for (const key of ['text', 'takeLabel', 'voice', 'emotion'] as const) {
      if (typeof cleaned[key] === 'string' && cleaned[key].trim() === '') delete cleaned[key];
    }
    for (const mapKey of ['textsByClip', 'emotionsByClip', 'speedsByClip'] as const) {
      if (isEmptyRecord(cleaned[mapKey])) delete cleaned[mapKey];
    }
    if (
      typeof cleaned.clipId === 'string' &&
      cleaned.clipId.trim() &&
      cleaned.clipIds === undefined
    ) {
      cleaned.clipIds = [cleaned.clipId.trim()];
      delete cleaned.clipId;
    }
    return cleaned;
  }
  if (
    cleaned.mode === 'align' &&
    cleaned.clipId === undefined &&
    Array.isArray(cleaned.clipIds) &&
    cleaned.clipIds.length === 1 &&
    typeof cleaned.clipIds[0] === 'string'
  ) {
    cleaned.clipId = cleaned.clipIds[0];
    delete cleaned.clipIds;
  }
  return cleaned;
}

function cleanPreviewInput(record: PlainRecord): PlainRecord {
  if (record.mode !== 'frames') return record;
  const cleaned = { ...record };
  if (typeof cleaned.frameIndex === 'number' && cleaned.frameIndices === undefined) {
    cleaned.frameIndices = [cleaned.frameIndex];
    delete cleaned.frameIndex;
  }
  if (
    typeof cleaned.clipId === 'string' &&
    cleaned.clipId.trim() &&
    cleaned.frameIndices === undefined
  ) {
    cleaned.mode = 'storyboard';
  }
  return cleaned;
}

function cleanSceneTiming(record: PlainRecord, isTemplate: boolean): PlainRecord {
  const cleaned = { ...record };
  const start = secondsToTicks(cleaned.startSec);
  if (start !== undefined && cleaned.startTick === undefined) {
    cleaned.startTick = start;
    delete cleaned.startSec;
  }
  const dur = secondsToTicks(cleaned.durationSec);
  if (dur !== undefined && dur > 0 && cleaned.durationTicks === undefined) {
    cleaned.durationTicks = dur;
    delete cleaned.durationSec;
  }
  if (cleaned.props === null) delete cleaned.props;
  if (
    isTemplate &&
    typeof cleaned.title === 'string' &&
    cleaned.clipTitle === undefined &&
    cleaned.clipId === undefined
  ) {
    cleaned.clipTitle = cleaned.title;
    delete cleaned.title;
  }
  return cleaned;
}

function renameKey(record: PlainRecord, from: string, to: string): PlainRecord {
  if (typeof record[from] !== 'string' || record[to] !== undefined) return record;
  const cleaned = { ...record, [to]: record[from] };
  delete cleaned[from];
  return cleaned;
}

function cleanInspectClipInput(record: PlainRecord): PlainRecord {
  const cleaned = { ...record };
  if (
    typeof cleaned.clipId === 'string' &&
    Array.isArray(cleaned.clipIds) &&
    cleaned.clipIds.length === 1 &&
    cleaned.clipIds[0] === cleaned.clipId
  ) {
    delete cleaned.clipIds;
  }
  return cleaned;
}

function cleanExportInput(record: PlainRecord): PlainRecord {
  const cleaned = { ...record };
  if (cleaned.preset === null) delete cleaned.preset;
  if (typeof cleaned.resolution === 'string') {
    const lower = cleaned.resolution.trim().toLowerCase();
    if (lower === '720p' || lower === '1080p' || lower === '4k') cleaned.resolution = lower;
  }
  return cleaned;
}

function cleanProposeSceneInput(record: PlainRecord): PlainRecord {
  const cleaned = { ...record };
  if (cleaned.kind === undefined) {
    if (typeof cleaned.templateId === 'string') cleaned.kind = 'template';
    else if (isPlainRecord(cleaned.scene)) cleaned.kind = 'primitive';
  }
  const isTemplate = cleaned.kind === 'template';
  if (isTemplate && typeof cleaned.label === 'string' && cleaned.takeLabel === undefined) {
    cleaned.takeLabel = cleaned.label;
    delete cleaned.label;
  }
  return cleanSceneTiming(cleaned, isTemplate);
}

const TOOL_NORMALIZERS: Partial<Record<VideoToolName, (record: PlainRecord) => unknown>> = {
  read_skill: cleanReadSkillInput,
  propose_auto_edit: cleanAudioPackageInput,
  propose_narration: cleanNarrationInput,
  preview: cleanPreviewInput,
  propose_scene: cleanProposeSceneInput,
  propose_custom_scene: (record) => cleanSceneTiming(record, false),
  inspect_template: (record) => renameKey(record, 'templateId', 'id'),
  apply_style_kit: (record) => renameKey(record, 'id', 'styleKitId'),
  inspect_clip: cleanInspectClipInput,
  export: cleanExportInput,
};

/** 清理无害别名、秒/刻度换算与常见位置漂移；安全边界与业务不变量仍由严格 Zod 契约强制校验。 */
export function normalizeVideoToolInput(name: VideoToolName, input: unknown): unknown {
  if (!isPlainRecord(input)) return input;
  return TOOL_NORMALIZERS[name]?.(input) ?? input;
}

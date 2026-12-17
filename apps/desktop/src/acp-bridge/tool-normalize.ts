import type { VideoToolName } from '@linetest/contracts';

type PlainRecord = Record<string, unknown>;

function isPlainRecord(value: unknown): value is PlainRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

const SKILL_PATH_PATTERN = /^([a-z0-9_-]+)\/(?:references\/)?([^/\\\0]+\.md)$/iu;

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

function cleanWorkInput(record: PlainRecord) {
  const next = { ...record };
  if (isPlainRecord(next.skill)) next.skill = normalizeSkillPair(next.skill);
  if (typeof next.skill === 'string' && SKILL_PATH_PATTERN.test(next.skill))
    next.skill = normalizeSkillPair({ name: next.skill });
  if (Array.isArray(next.skills))
    next.skills = next.skills.map((item) =>
      isPlainRecord(item) ? normalizeSkillPair(item) : item,
    );
  return next;
}

function asTimes(value: unknown) {
  return typeof value === 'number' ? [value] : value;
}

function atTime(value: unknown) {
  if (!isPlainRecord(value) || value.atSec !== undefined || value.startSec === undefined)
    return value;
  return { ...value, atSec: value.startSec };
}

function cleanOperation(value: unknown) {
  if (!isPlainRecord(value)) return value;
  if (value.op === 'set_audio' && Array.isArray(value.sfx))
    return { ...value, sfx: value.sfx.map(atTime) };
  return atTime(value);
}

function cleanTimelineInput(record: PlainRecord) {
  if (Array.isArray(record.ops)) {
    const [only] = record.ops;
    // 只有一项操作时才知道顶层时间属于哪项，不能把一次定位广播给整批片段。
    if (
      record.ops.length === 1 &&
      isPlainRecord(only) &&
      only.startSec === undefined &&
      record.startSec !== undefined
    ) {
      return { ...record, ops: [cleanOperation({ ...only, startSec: record.startSec })] };
    }
    return { ...record, ops: record.ops.map(cleanOperation) };
  }
  if (record.ops === undefined && typeof record.op === 'string')
    return { ...record, ops: [cleanOperation(record)] };
  return record;
}

function cleanNarrationInput(record: PlainRecord) {
  if (Array.isArray(record.items)) return { ...record, items: record.items.map(atTime) };
  if (record.items === undefined && record.text !== undefined) {
    const item = atTime(
      Object.fromEntries(
        ['clipId', 'atSec', 'startSec', 'durationSec', 'title', 'text', 'secondaryText']
          .filter((key) => record[key] !== undefined)
          .map((key) => [key, record[key]]),
      ),
    );
    return { ...record, items: [item] };
  }
  if (record.clipId !== undefined && record.clipIds === undefined)
    return { ...record, clipIds: [record.clipId] };
  return record;
}

function cleanPreviewInput(record: PlainRecord) {
  const next = { ...record };
  if (next.atSec !== undefined) next.atSec = asTimes(next.atSec);
  if (next.rangeSec === undefined && (next.startSec !== undefined || next.endSec !== undefined))
    next.rangeSec = [next.startSec, next.endSec];
  if (isPlainRecord(next.rangeSec)) next.rangeSec = [next.rangeSec.startSec, next.rangeSec.endSec];
  return next;
}

function cleanMediaInput(record: PlainRecord) {
  const times = record.framesAtSec === undefined ? record.frameAtSec : record.framesAtSec;
  return times === undefined ? record : { ...record, framesAtSec: asTimes(times) };
}

function cleanExportInput(record: PlainRecord) {
  const next = { ...record };
  if (next.preset === null) delete next.preset;
  if (typeof next.resolution === 'string') next.resolution = next.resolution.trim().toLowerCase();
  return next;
}

const TOOL_NORMALIZERS: Partial<Record<VideoToolName, (record: PlainRecord) => unknown>> = {
  inspect_work: cleanWorkInput,
  inspect_media: cleanMediaInput,
  write_scene: atTime,
  edit_timeline: cleanTimelineInput,
  speak_narration: cleanNarrationInput,
  preview_canvas: cleanPreviewInput,
  export_work: cleanExportInput,
};

/** 只补齐缺省字段，显式传入的无效值仍交给契约拒绝。桥与宿主重复执行时保持相同结果。 */
export function normalizeVideoToolInput(name: VideoToolName, input: unknown): unknown {
  if (!isPlainRecord(input)) return input;
  return TOOL_NORMALIZERS[name]?.(input) ?? input;
}

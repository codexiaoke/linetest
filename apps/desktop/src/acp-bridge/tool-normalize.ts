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

// 只改副本。正式字段即使无效也优先交契约校验，消费掉全部已知别名，避免二次换算。
function rename(next: PlainRecord, field: string, ...aliases: string[]) {
  for (const alias of aliases) {
    if (next[field] === undefined && next[alias] !== undefined) next[field] = next[alias];
    delete next[alias];
  }
}

function atTime(value: unknown) {
  if (!isPlainRecord(value) || value.startSec === undefined) return value;
  const next = { ...value };
  rename(next, 'atSec', 'startSec');
  return next;
}

function cleanProposalMeta(record: PlainRecord): PlainRecord {
  if (typeof record.plan !== 'string') return record;
  const plan = Array.from(record.plan.trim()).slice(0, 24).join('').trim();
  return { ...record, plan };
}

function cleanSceneInput(record: PlainRecord) {
  const next = atTime(cleanProposalMeta(record));
  if (!isPlainRecord(next) || typeof next.fileName !== 'string') return next;
  // 只剥离直接子文件的作品目录，防止桥与宿主逐次剥掉嵌套路径。
  const name = next.fileName
    .trim()
    .replace(/^scenes\/(?:\.staging\/)?(?=[^/]+$)/u, '')
    .trim();
  const fileName = name.replace(/^([a-zA-Z0-9._-]+)\.(?:html?|svg|m?js|jsx)$/iu, '$1.ts');
  return { ...next, fileName };
}

function linearVolumeToGainDb(volume: number, minDb: number, maxDb: number): number {
  if (volume <= 0) return minDb;
  const raw = 20 * Math.log10(volume);
  return Math.min(maxDb, Math.max(minDb, Number(raw.toFixed(2))));
}

function cleanVolume(next: PlainRecord, minDb = -48, maxDb = 12) {
  const { volume } = next;
  if (next.gainDb === undefined && volume !== undefined)
    next.gainDb =
      typeof volume === 'number' && Number.isFinite(volume)
        ? linearVolumeToGainDb(volume, minDb, maxDb)
        : volume;
  delete next.volume;
}

function cleanAudioSource(source: PlainRecord) {
  const next = { ...source };
  rename(next, 'trackId', 'track');
  cleanVolume(next);
  return next;
}

function cleanBgm(value: unknown) {
  if (typeof value === 'string' && value.trim()) return { presetId: value.trim() };
  if (!isPlainRecord(value)) return value;
  const { preset, bgmId, id, asset, ...bgm } = cleanAudioSource(value);
  // 素材和预设互斥，任一正式字段存在时都不能再从别名补另一种来源。
  if (bgm.presetId === undefined && bgm.assetId === undefined) {
    if (preset !== undefined) bgm.presetId = preset;
    else if (bgmId !== undefined) bgm.presetId = bgmId;
    else if (id !== undefined) bgm.presetId = id;
    else if (asset !== undefined) bgm.assetId = asset;
  }
  rename(bgm, 'loopToEnd', 'loop');
  return bgm;
}

function cleanSoundCue(value: unknown) {
  const timed = atTime(value);
  if (!isPlainRecord(timed)) return timed;
  const cue = cleanAudioSource(timed);
  rename(cue, 'sfxId', 'preset', 'presetId', 'id');
  if (timed.sfxId === undefined && cue.sfxId === 'soft_click') cue.sfxId = 'click';
  return cue;
}

function cleanPlacement(value: PlainRecord) {
  const next = { ...value };
  rename(next, 'syncVoice', 'sync_voice', 'extractVoice', 'detachAudio');
  rename(next, 'enhanceVoice', 'enhance_voice', 'enhanceAudio', 'denoiseVoice');
  return atTime(next);
}

function cleanOperation(value: unknown) {
  if (isPlainRecord(value) && value.op === 'place_media') return cleanPlacement(value);
  if (!isPlainRecord(value) || value.op !== 'set_audio') return atTime(value);
  const next = { ...value };
  if (next.bgm !== undefined) next.bgm = cleanBgm(next.bgm);
  if (Array.isArray(next.sfx)) next.sfx = next.sfx.map(cleanSoundCue);
  if (isPlainRecord(next.ducking)) {
    const ducking = { ...next.ducking };
    if (ducking.enabled === undefined) ducking.enabled = true;
    cleanVolume(ducking, -24, 0);
    next.ducking = ducking;
  }
  return next;
}

function cleanTimelineInput(record: PlainRecord) {
  if (Array.isArray(record.ops)) {
    const [only] = record.ops;
    // 只有一项操作时才知道顶层时间属于哪项，不能把一次定位广播给整批片段。
    if (
      record.ops.length === 1 &&
      isPlainRecord(only) &&
      ['place_media', 'update_clip', 'split_clip'].includes(String(only.op)) &&
      only.startSec === undefined &&
      only.atSec === undefined &&
      record.startSec !== undefined
    ) {
      return { ...record, ops: [cleanOperation({ ...only, atSec: record.startSec })] };
    }
    return { ...record, ops: record.ops.map(cleanOperation) };
  }
  if (record.ops === undefined && typeof record.op === 'string') {
    const operation = { ...record };
    for (const key of [
      'summary',
      'plan',
      'supersedesCardId',
      'withdrawCardId',
      'reason',
      'commands',
    ])
      delete operation[key];
    return { ...record, ops: [cleanOperation(operation)] };
  }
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
  if (typeof next.maxEdge === 'number' && Number.isFinite(next.maxEdge))
    next.maxEdge = Math.min(960, Math.max(320, Math.round(next.maxEdge)));
  if (typeof next.fps === 'number' && Number.isFinite(next.fps))
    next.fps = Math.min(30, Math.max(10, Math.round(next.fps)));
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
  write_scene: cleanSceneInput,
  edit_timeline: (record) => cleanTimelineInput(cleanProposalMeta(record)),
  speak_narration: (record) => cleanNarrationInput(cleanProposalMeta(record)),
  preview_canvas: cleanPreviewInput,
  export_work: cleanExportInput,
};

/** 兼容参数简写并限制预览开销，预设等业务字段仍由契约校验。桥与宿主重复执行时保持相同结果。 */
export function normalizeVideoToolInput(name: VideoToolName, input: unknown): unknown {
  if (!isPlainRecord(input)) return input;
  return TOOL_NORMALIZERS[name]?.(input) ?? input;
}

import { randomUUID } from 'node:crypto';
import { frameToTickRange, timelineDuration } from '@linetest/core';
import {
  MAX_PROMPT_REFERENCES,
  type VoiceNoteTarget,
  type WorkAnnotation,
  promptReferenceKey,
  promptReferenceLabel,
  TICKS_PER_SECOND,
  type PromptReference,
  type ResolvedTimeline,
  type TickRange,
  type WorkDocument,
} from '@linetest/contracts';
import type { AssetAnalysisService } from '../../domains/media/index.js';
import type { TemplateKind, TemplateId } from '@linetest/contracts';
import { redactBuiltinText, type TextRedaction } from '../builtin/engine/redaction.js';

/** 发送时读取当前工作台所见的作品投影、锚点展开后的时间和本作品的素材缓存。 */
export interface ReferenceSource {
  work: WorkDocument;
  conversationId?: string | undefined;
  previewId?: string | undefined;
  baseDurationTicks?: number;
  timeline: ResolvedTimeline;
  analysis: Pick<AssetAnalysisService, 'understanding'>;
  templates?: {
    inspect(kind: TemplateKind, id: TemplateId): { name: string; tagline?: string } | undefined;
  };
  addAnnotation: (note: WorkAnnotation) => void;
  redactionKey?: TextRedaction | undefined;
}

type ResolvedRef = { label: string; line: string };

function seconds(tick: number) {
  return (tick / TICKS_PER_SECOND).toFixed(1);
}

function interval(range: TickRange) {
  return seconds(range.startTick) + '–' + seconds(range.endTick) + ' 秒';
}

function cleanText(value: string, key?: TextRedaction) {
  // 先脱敏再截断，防止短标签保留部分密钥；用户文本不能换行伪造另一条引用。
  return redactBuiltinText(value.replace(/[\r\n\u2028\u2029]+/gu, ' '), key);
}

function resolveRangeRef(
  ref: Extract<PromptReference, { kind: 'range' }>,
  { timeline, previewId }: ReferenceSource,
): ResolvedRef | undefined {
  if (!timeline.clips.some((clip) => clip.range.endTick >= ref.range.endTick)) return;
  const time =
    previewId && seconds(ref.range.startTick) === seconds(ref.range.endTick)
      ? seconds(ref.range.startTick) + ' 秒'
      : promptReferenceLabel(ref, '');
  const label = (previewId ? '试看中的 ' : '') + time;
  return { label, line: '时间轴 ' + label };
}

function resolveAnnotationRef(
  ref: Extract<PromptReference, { kind: 'annotation' }>,
  { work }: ReferenceSource,
  key?: TextRedaction,
): ResolvedRef | undefined {
  const note = work.annotations.find((item) => item.id === ref.annotationId);
  if (!note) return;
  const text = cleanText(note.text, key);
  const time = note.durationTicks
    ? interval({ startTick: note.atTick, endTick: note.atTick + note.durationTicks })
    : seconds(note.atTick) + ' 秒';
  return {
    label: promptReferenceLabel(ref, text),
    line: `批注「${text}」，时间轴 ${time}（annotationId: ${note.id}）`,
  };
}

function resolveClipRef(
  ref: Extract<PromptReference, { kind: 'clip' }>,
  { work, timeline }: ReferenceSource,
  key?: TextRedaction,
): ResolvedRef | undefined {
  const clip = work.tracks.flatMap((track) => track.clips).find((item) => item.id === ref.clipId);
  const timing = timeline.clips.find((item) => item.clipId === ref.clipId);
  if (!clip || !timing) return;
  const label = promptReferenceLabel(ref, cleanText(clip.title, key));
  return {
    label,
    line: `片段「${label}」，时间轴 ${interval(timing.range)}（clipId: ${clip.id}）`,
  };
}

function resolveAssetRef(
  ref: Extract<PromptReference, { kind: 'asset' | 'shot' | 'transcript' }>,
  { work, analysis }: ReferenceSource,
  key?: TextRedaction,
): ResolvedRef | undefined {
  const asset = work.assets.find((item) => item.id === ref.assetId);
  if (!asset) return;
  const name = cleanText(asset.location.path.split(/[\\/]/).at(-1) || '未命名素材', key);
  // 图片、尚未完成分析的原片也可按登记 ID 引用；镜头与句段必须匹配当前指纹的缓存。
  const detail = analysis.understanding(asset.id);
  if (detail && detail.sha256 !== asset.sha256) return;
  if (ref.kind === 'asset') return { label: name, line: `素材「${name}」（assetId: ${asset.id}）` };
  if (!detail) return;
  if (ref.kind === 'shot') {
    const shot = detail.shots[ref.shotIndex];
    if (!shot) return;
    return {
      label: promptReferenceLabel(ref, name),
      line: `素材「${name}」第 ${ref.shotIndex + 1} 个镜头，素材时间 ${interval(shot)}（assetId: ${asset.id}, shotIndex: ${ref.shotIndex}）`,
    };
  }
  if (detail.transcript.status !== 'done') return;
  const segment = detail.transcript.result.segments[ref.segmentIndex];
  if (!segment) return;
  const text = cleanText(segment.text, key);
  const chars = Array.from(text);
  const excerpt = chars.length > 60 ? chars.slice(0, 60).join('') + '…' : text;
  return {
    label: promptReferenceLabel(ref, text),
    line: `台词「${excerpt}」，出自素材「${name}」${interval(segment)}（assetId: ${asset.id}, segmentIndex: ${ref.segmentIndex}）`,
  };
}

function resolveTemplateRef(
  ref: Extract<PromptReference, { kind: 'template' }>,
  { templates }: ReferenceSource,
  key?: TextRedaction,
): ResolvedRef | undefined {
  const found = templates?.inspect(ref.templateKind, ref.templateId);
  if (templates && !found) return;
  const kindLabel =
    ref.templateKind === 'style_kit'
      ? '风格包'
      : ref.templateKind === 'blueprint'
        ? '配方'
        : '画件模板';
  const name = cleanText(found?.name ?? ref.label ?? ref.templateId, key);
  return {
    label: promptReferenceLabel(ref, name),
    line: `本轮指定${kindLabel}「${name}」（kind: ${ref.templateKind}, id: ${ref.templateId}）`,
  };
}

function resolveOne(ref: PromptReference, source: ReferenceSource, key?: TextRedaction) {
  switch (ref.kind) {
    case 'range':
      return resolveRangeRef(ref, source);
    case 'annotation':
      return resolveAnnotationRef(ref, source, key);
    case 'clip':
      return resolveClipRef(ref, source, key);
    case 'asset':
    case 'shot':
    case 'transcript':
      return resolveAssetRef(ref, source, key);
    case 'template':
      return resolveTemplateRef(ref, source, key);
  }
}

/** 保留首次出现顺序。已删除或缓存失效的项同时从提示和用户消息剔除，不信任客户端标签。 */
export function resolvePromptReferences(
  input: PromptReference[],
  source: ReferenceSource,
  key = source.redactionKey,
) {
  const seen = new Set<string>();
  const references: PromptReference[] = [];
  const lines: string[] = [];
  for (const ref of input) {
    const id = promptReferenceKey(ref);
    // 标识必须原样可寻址，含凭据时不能将其原文落库，也不能发送替换后的无效标识。
    if (seen.has(id) || (key && redactBuiltinText(id, key) !== id)) continue;
    seen.add(id);
    const resolved = resolveOne(ref, source, key);
    if (!resolved) continue;
    references.push({ ...ref, label: resolved.label });
    lines.push('- ' + resolved.line);
  }
  const text = lines.length ? redactBuiltinText('【用户引用】\n' + lines.join('\n'), key) : '';
  return { references, text };
}

function validateVoiceTargetBounds(
  source: ReferenceSource,
  references: PromptReference[],
  text: string,
  target: VoiceNoteTarget,
) {
  if (!text.trim() || target.workId !== source.work.metadata.id)
    throw new Error('请在原作品中填写批注内容');
  if (references.length >= MAX_PROMPT_REFERENCES) throw new Error('请为语音批注留出一个引用位置');
  if (target.conversationId !== source.conversationId) throw new Error('对话已切换，请重新录音');
  if (target.previewId && source.previewId && target.previewId !== source.previewId)
    throw new Error('试看内容已切换，请重新选取');
  const end = timelineDuration(source.timeline);
  const atTick =
    'range' in target
      ? target.range.startTick
      : frameToTickRange(target.frameIndex, source.work.fps).startTick;
  if (atTick >= end || ('range' in target && target.range.endTick > end))
    throw new Error('批注位置超出当前作品，请重新选取');
  return { end, atTick };
}

function buildPreviewOnlyRange(
  source: ReferenceSource,
  target: VoiceNoteTarget,
  atTick: number,
  end: number,
): TickRange {
  if (!target.direct || !source.previewId || target.previewId !== source.previewId) {
    throw new Error('这段还在待审修改里，先接受修改再留言，或直接发给导演');
  }
  return 'range' in target
    ? target.range
    : {
        startTick: atTick,
        endTick: Math.min(end, frameToTickRange(target.frameIndex, source.work.fps).endTick),
      };
}

/** 握手及截图校验成功后才接受审片意见。先按可见投影解析其他引用，避免写批注退出试看后引用丢失。 */
export function resolveTurnReferences(
  source: ReferenceSource,
  references: PromptReference[],
  text: string,
  target?: VoiceNoteTarget,
) {
  const key = source.redactionKey;
  if (!target) return resolvePromptReferences(references, source, key);
  const { end, atTick } = validateVoiceTargetBounds(source, references, text, target);
  // 必须完整落在正式作品内。部分越过片尾的时间段也不能悄悄截短成另一个意见。
  const baseEnd = source.baseDurationTicks ?? end;
  if (atTick >= baseEnd || ('range' in target && target.range.endTick > baseEnd)) {
    const range = buildPreviewOnlyRange(source, target, atTick, end);
    return resolvePromptReferences([...references, { kind: 'range', range }], source, key);
  }
  if (target.direct) throw new Error('试看内容已变化，请重新确认批注位置');
  const note: WorkAnnotation = {
    id: randomUUID(),
    atTick,
    text: text.trim(),
    status: 'open',
    ...('range' in target && { durationTicks: target.range.endTick - atTick }),
    ...('region' in target && target.region && { region: target.region }),
  };
  const resolved = resolvePromptReferences(
    [...references, { kind: 'annotation', annotationId: note.id }],
    { ...source, work: { ...source.work, annotations: [...source.work.annotations, note] } },
    key,
  );
  source.addAnnotation(note);
  return resolved;
}

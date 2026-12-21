import { z } from 'zod';

/** 只传结构化证据，不把网页、素材描述或模型文字当成质检指令。 */
export const QualitySignalsSchema = z.strictObject({
  hard: z.array(z.string()),
  advice: z.array(z.string()),
  scenes: z.array(z.string()),
  previewed: z.boolean(),
});
type Signals = z.infer<typeof QualitySignalsSchema>;
const hard = new Set([
  'overflow',
  'text_truncated',
  'outside_safe_area',
  'overlap',
  'text_overlap',
  'pointer_offscreen',
  'face_occluded',
  'text_occluded',
  'media_decode_failed',
  'compile_failed',
  'smoke_failed',
  'smoke_test_failed',
]);
const advice = new Set([
  'small_text',
  'blurry_3d_scale',
  'font_too_small',
  'text_overflow',
  'empty_opening',
  'edge_crowded',
  'sparse_frame',
  'static',
  'no_transition',
]);
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function records(value: unknown) {
  return Array.isArray(value) ? value.map(record) : [];
}

function issueSignals(issues: unknown, result: Signals) {
  for (const item of records(issues)) {
    const code = String(item.kind ?? item.code ?? item.category ?? '阻断项');
    const message = String(item.message ?? '');
    if (/主画面轨.*空档/u.test(message)) {
      result.hard.push('main_track_gap');
      continue;
    }
    if (
      hard.has(code) ||
      /^(?:custom_scene_)?(?:compile|smoke(?:_test)?)_(?:error|failed)$/iu.test(code)
    )
      result.hard.push(code);
    else if (item.severity === 'error')
      result.hard.push(
        [
          'missing_asset',
          'unconfirmed_license',
          'layout',
          'custom_scene',
          'outdated_template',
        ].includes(code)
          ? code
          : '预检阻断',
      );
    else if (advice.has(code)) result.advice.push(code);
    else if (item.severity === 'warning') result.advice.push('预检提醒');
  }
}

function collectScenes(
  name: string,
  card: Record<string, unknown>,
  input: Record<string, unknown>,
) {
  const ids = new Set<string>();
  if (card.status === 'blocked_by_lock') return [];
  const scene = name === 'write_scene';
  for (const command of records(card.commands)) {
    const clip = record(command.clip);
    const id = clip.id ?? command.clipId;
    if (typeof id !== 'string') continue;
    const takes = [...records(clip.takes), record(command.take)];
    // 自定义画面可能同卡创建点击音效，不能把音效片段计为新的画面版本。
    if (name === 'write_scene' && !takes.some((t) => record(t.payload).kind === 'custom_scene'))
      continue;
    if (
      scene ||
      command.trackId === 'main' ||
      takes.some((take) =>
        ['custom_scene', 'primitive_scene'].includes(String(record(take.payload).kind)),
      )
    )
      ids.add(id);
  }
  if (scene && card.cardId && !ids.size) ids.add(String(input.clipId ?? card.cardId));
  return [...ids];
}

function previewSignals(data: Record<string, unknown>, result: Signals) {
  issueSignals(record(data.motion).layoutIssues, result);
  const frames = records(data.frames);
  result.previewed = frames.length > 0;
  for (const frame of frames) issueSignals(frame.issues, result);
  // 主轨硬切单列，片段内部和转场中的突变均需导演复核。
  if (records(record(data.motion).jumps).length) result.advice.push('motion_jump');
  const review = record(data.review);
  if (Array.isArray(review.staticWarnings) && review.staticWarnings.length)
    result.advice.push('静止画面风险');
  if (review.transitionOverlapSec === 0 && frames.length > 1) result.advice.push('无转场');
  if (
    Array.isArray(review.seamWarnings) &&
    review.seamWarnings.some((warning) => /主画面轨.*空档/u.test(String(warning)))
  )
    result.hard.push('main_track_gap');
  if (Array.isArray(review.mobileLegibilityWarnings) && review.mobileLegibilityWarnings.length)
    result.advice.push('小屏文字可读性');
}

/** 在压缩修改卡和故事板之前读取原始结果，避免命令列表或静止风险在回执中丢失。 */
export function extractQualitySignals(name: string, input: unknown, output: unknown): Signals {
  const data = record(output);
  const args = record(input);
  const result: Signals = { hard: [], advice: [], scenes: [], previewed: false };
  if (name === 'export_work') issueSignals(record(data.preflight).issues, result);
  if (name === 'preview_canvas') {
    previewSignals(data, result);
  } else if (['write_scene', 'edit_timeline', 'speak_narration'].includes(name)) {
    issueSignals(data.diagnostics, result);
    result.scenes = collectScenes(name, record(data.card), args);
    if (
      name === 'write_scene' &&
      /(?:编译|冒烟|试跑).*(?:失败|未返回|异常)|(?:compile|smoke).*fail/iu.test(
        String(data.message),
      )
    )
      result.hard.push('自定义画面校验失败');
  } else if (name === 'export_work' && args.kind === 'preflight' && data.ok === false)
    result.hard.push('导出预检阻断');
  if (
    name === 'preview_canvas' ||
    ['write_scene', 'edit_timeline', 'speak_narration'].includes(name) ||
    (name === 'export_work' && args.kind === 'preflight')
  )
    issueSignals(data.issues, result);
  return { ...result, hard: [...new Set(result.hard)], advice: [...new Set(result.advice)] };
}

/** 每轮按片段累计同类排版问题。只在当前回执给出建议，不追加回合或强停创作。 */
export class QualityTracker {
  private readonly streaks = new Map<string, Map<string, number>>();
  observe(signals: Signals) {
    for (const id of signals.scenes) {
      const previous = this.streaks.get(id);
      const current = new Map<string, number>();
      const codes = [...signals.hard, ...signals.advice.filter((code) => code === 'text_overflow')];
      for (const code of codes) {
        const count = (previous?.get(code) ?? 0) + 1;
        current.set(code, count);
        if (count === 3 || count === 5)
          signals.advice.push(
            `该片段连续 ${count} 版出现 ${code}。可见溢出且未遮挡时保留当前版，确有裁切再简化布局、留足行高，勿继续提交探针。`,
          );
      }
      if (current.size) this.streaks.set(id, current);
      else this.streaks.delete(id);
    }
  }
}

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
  'face_occluded',
  'media_decode_failed',
  'compile_failed',
  'smoke_failed',
  'smoke_test_failed',
]);
const advice = new Set(['small_text', 'font_too_small', 'static', 'no_transition']);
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
  const scene = name === 'propose_scene' || name === 'propose_custom_scene';
  for (const command of records(card.commands)) {
    const clip = record(command.clip);
    const id = clip.id ?? command.clipId;
    if (typeof id !== 'string') continue;
    const takes = [...records(clip.takes), record(command.take)];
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
  const frames = records(data.frames);
  result.previewed = frames.length > 0;
  for (const frame of frames) issueSignals(frame.issues, result);
  const review = record(data.review);
  if (Array.isArray(review.staticWarnings) && review.staticWarnings.length)
    result.advice.push('静止画面风险');
  if (review.transitionOverlapSec === 0 && frames.length > 1) result.advice.push('无转场');
  if (Array.isArray(review.mobileLegibilityWarnings) && review.mobileLegibilityWarnings.length)
    result.advice.push('小屏文字可读性');
}

/** 在压缩修改卡和故事板之前读取原始结果，避免命令列表或静止风险在回执中丢失。 */
export function extractQualitySignals(name: string, input: unknown, output: unknown): Signals {
  const data = record(output);
  const args = record(input);
  const result: Signals = { hard: [], advice: [], scenes: [], previewed: false };
  if (name === 'preview') {
    previewSignals(data, result);
  } else if (name.startsWith('propose_')) {
    issueSignals(data.diagnostics, result);
    result.scenes = collectScenes(name, record(data.card), args);
    if (
      name === 'propose_custom_scene' &&
      /(?:编译|冒烟|试跑).*(?:失败|未返回|异常)|(?:compile|smoke).*fail/iu.test(
        String(data.message),
      )
    )
      result.hard.push('自定义画面校验失败');
  } else if (name === 'export' && args.kind === 'preflight' && data.ok === false)
    result.hard.push('导出预检阻断');
  if (
    name === 'preview' ||
    name.startsWith('propose_') ||
    (name === 'export' && args.kind === 'preflight')
  )
    issueSignals(data.issues, result);
  return { ...result, hard: [...new Set(result.hard)], advice: [...new Set(result.advice)] };
}

/** 每轮独立预算。只要求经正常制卡流程修复，风险建议随回执展示，不触发重写。 */
export class QualityTracker {
  private readonly scenes = new Set<string>();
  private readonly errors = new Set<string>();
  private checked = false;
  private fixes = 0;
  constructor(private readonly limit = 2) {}
  observe(signals: Signals) {
    if (signals.previewed) {
      this.checked = true;
      // 抽帧复核已无硬伤时清空此前挂起的错误，避免已修复的问题再次触发返修。
      if (!signals.hard.length) this.errors.clear();
    }
    for (const id of signals.scenes) this.scenes.add(id);
    for (const error of signals.hard) this.errors.add(error);
  }
  finishTurn(hasToolResults = false) {
    if (this.errors.size && this.fixes < Math.min(2, this.limit)) {
      this.fixes++;
      const issues = [...this.errors].join('、');
      this.errors.clear();
      return (
        '请核查并修复明确的质量问题（' +
        issues +
        '），通过新修改卡处理，尊重定稿锁，不要撤销已接受卡。无法修复时如实告知。'
      );
    }
    if (!hasToolResults && !this.checked && this.scenes.size >= 2) {
      this.checked = true;
      return '本轮涉及多幕画面，建议用 preview 抽帧自检一次。只修明确硬伤，不要撤销已接受卡。';
    }
  }
}

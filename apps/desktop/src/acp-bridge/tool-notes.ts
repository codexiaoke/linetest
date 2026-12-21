import { VideoToolSchemas } from '@linetest/contracts';
import { publicToolError, publicToolField } from './tool-output.js';

const HARD_CODES = new Set([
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

const ADVICE_CODES = new Set([
  'small_text',
  'blurry_3d_scale',
  'font_too_small',
  'text_overflow',
  'empty_opening',
  'edge_crowded',
  'static',
  'no_transition',
]);

function publicLabel(text: string, clean: (value: string) => string): string {
  const cleaned = clean(text);
  const field = publicToolField('', cleaned);
  if (typeof field === 'string' && field !== cleaned) return field;
  return publicToolError(new Error(cleaned)) === cleaned ? cleaned : '已隐藏本地路径';
}

/**
 * 预览大纲与配音都使用宿主回传的秒数。各句之和不代表整片长度，避免误报包含留白的结束时间。
 */
export function buildTimingNote(
  data: Record<string, unknown>,
  clean: (text: string) => string = (text) => text,
): string {
  if (
    data.outline &&
    typeof data.outline === 'object' &&
    'totalDurationSec' in data.outline &&
    typeof data.outline.totalDurationSec === 'number'
  )
    return `全片时长 ${data.outline.totalDurationSec.toFixed(3)} 秒。\n`;
  if (!data.durationSecByClip) return '';
  const durations = VideoToolSchemas.speak_narration.output.shape.durationSecByClip.parse(
    data.durationSecByClip,
  );
  const entries = Object.entries(durations ?? {});
  if (!entries.length) return '';
  const total = entries.reduce((sum, [, sec]) => sum + sec, 0);
  const clips = entries
    .map(([id, sec]) => `${publicLabel(id, clean)} ${sec.toFixed(2)}s`)
    .join(' · ');
  return `本批旁白合计 ${total.toFixed(3)} 秒（${clips}）。如需缩时，请优先删改文稿并重配，避免裁掉语音。\n`;
}

function collectIssueCodes(items: unknown, hard: Set<string>, advice: Set<string>): void {
  if (!Array.isArray(items)) return;
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const code = String(item.kind ?? item.code ?? item.category ?? '');
    if (!code) continue;
    if (
      HARD_CODES.has(code) ||
      /^(?:custom_scene_)?(?:compile|smoke(?:_test)?)_(?:error|failed)$/iu.test(code) ||
      item.severity === 'error'
    ) {
      hard.add(code);
    } else if (ADVICE_CODES.has(code) || item.severity === 'warning') {
      advice.add(code);
    }
  }
}

/** 为外部 ACP 工具回执生成与内置导演一致的硬伤/建议摘要行，使两个通道看到相同的修复优先级。 */
export function buildQualityNote(output: Record<string, unknown>): string {
  const hard = new Set<string>();
  const advice = new Set<string>();
  if (output.motion && typeof output.motion === 'object' && 'layoutIssues' in output.motion)
    collectIssueCodes(output.motion.layoutIssues, hard, advice);
  collectIssueCodes(output.diagnostics, hard, advice);
  collectIssueCodes(output.issues, hard, advice);
  if (Array.isArray(output.frames)) {
    for (const frame of output.frames) {
      if (frame && typeof frame === 'object') {
        collectIssueCodes((frame as Record<string, unknown>).issues, hard, advice);
      }
    }
  }
  const lines: string[] = [];
  if (hard.size) {
    lines.push(
      `需修复问题：${[...hard].join('、')}（请通过新修改卡修复，尊重定稿锁，不要撤销已接受卡；无法修复时如实说明）`,
    );
  }
  if (advice.size) {
    lines.push(`可选建议（无需强制修改）：${[...advice].join('、')}`);
  }
  return lines.length ? '\n' + lines.join('\n') : '';
}

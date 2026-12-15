import type { Box, Part, PreparedObject } from '../core/frame-types.js';
import { clamp, sampleSpring } from '../motion/math-sampling.js';
import { latest, type ActionSample } from './actions.js';
import { fittedLabel, panel, pill, slot } from './parts.js';

type Mascot = Extract<PreparedObject, { kind: 'mascot_badge' }>;
type Mood = Mascot['mood'];

interface MascotContext {
  readonly box: Box;
  readonly font: number;
  readonly phase: number;
  readonly samples: ActionSample[];
}

interface FaceMetrics {
  readonly r: number;
  readonly strokeW: number;
  readonly ink: string;
  readonly eyeLx: number;
  readonly eyeRx: number;
  readonly eyeY: number;
  readonly eyeR: number;
  readonly faceFill: string;
  readonly faceShade: string;
}

const MOOD_CYCLE: readonly Mood[] = [
  'happy',
  'thinking',
  'confused',
  'sweat',
  'idea',
  'pray',
  'confident',
  'surprised',
];

function isMood(value: unknown): value is Mood {
  return typeof value === 'string' && (MOOD_CYCLE as readonly string[]).includes(value);
}

/** 根据 step 动作或默认配置确定当前表情，全部状态由帧进度确定性求值。 */
function resolveMood(object: Mascot, samples: ActionSample[]): Mood {
  const step = latest(samples, 'step');
  if (!step) return object.mood;
  if (isMood(step.action.params.mood)) return step.action.params.mood;
  const idx = step.action.params.index ?? step.action.params.to;
  if (typeof idx === 'number' && Number.isFinite(idx)) {
    const wrapped = ((Math.round(idx) % MOOD_CYCLE.length) + MOOD_CYCLE.length) % MOOD_CYCLE.length;
    return MOOD_CYCLE[wrapped] ?? object.mood;
  }
  return object.mood;
}

function renderEyes(mood: Mood, blinking: boolean, m: FaceMetrics): string {
  const { eyeLx, eyeRx, eyeY, eyeR, ink, strokeW, r } = m;
  if (blinking) {
    return `<path d="M${eyeLx - eyeR} ${eyeY} Q${eyeLx} ${eyeY + eyeR * 0.6} ${eyeLx + eyeR} ${eyeY} M${eyeRx - eyeR} ${eyeY} Q${eyeRx} ${eyeY + eyeR * 0.6} ${eyeRx + eyeR} ${eyeY}" fill="none" stroke="${ink}" stroke-width="${strokeW}" stroke-linecap="round"/>`;
  }
  if (mood === 'happy') {
    return `<path d="M${eyeLx - eyeR * 1.1} ${eyeY + eyeR * 0.2} Q${eyeLx} ${eyeY - eyeR * 1.1} ${eyeLx + eyeR * 1.1} ${eyeY + eyeR * 0.2}" fill="none" stroke="${ink}" stroke-width="${strokeW}" stroke-linecap="round"/><circle cx="${eyeRx}" cy="${eyeY}" r="${eyeR}" fill="${ink}"/><circle cx="${eyeRx + eyeR * 0.28}" cy="${eyeY - eyeR * 0.28}" r="${eyeR * 0.28}" fill="#ffffff"/>`;
  }
  if (mood === 'surprised') {
    return `<circle cx="${eyeLx}" cy="${eyeY}" r="${eyeR * 1.25}" fill="${ink}"/><circle cx="${eyeRx}" cy="${eyeY}" r="${eyeR * 1.25}" fill="${ink}"/><circle cx="${eyeLx + eyeR * 0.3}" cy="${eyeY - eyeR * 0.3}" r="${eyeR * 0.35}" fill="#ffffff"/><circle cx="${eyeRx + eyeR * 0.3}" cy="${eyeY - eyeR * 0.3}" r="${eyeR * 0.35}" fill="#ffffff"/>`;
  }
  const lookDx = mood === 'thinking' ? r * 0.04 : mood === 'confused' ? -r * 0.03 : 0;
  const lookDy = mood === 'thinking' || mood === 'idea' ? -r * 0.05 : 0;
  return `<circle cx="${eyeLx + lookDx}" cy="${eyeY + lookDy}" r="${eyeR}" fill="${ink}"/><circle cx="${eyeRx + lookDx}" cy="${eyeY + lookDy}" r="${eyeR}" fill="${ink}"/><circle cx="${eyeLx + lookDx + eyeR * 0.26}" cy="${eyeY + lookDy - eyeR * 0.26}" r="${eyeR * 0.28}" fill="#ffffff"/><circle cx="${eyeRx + lookDx + eyeR * 0.26}" cy="${eyeY + lookDy - eyeR * 0.26}" r="${eyeR * 0.28}" fill="#ffffff"/>`;
}

function renderBrows(mood: Mood, m: FaceMetrics): string {
  const { eyeLx, eyeRx, eyeY, eyeR, ink, strokeW } = m;
  switch (mood) {
    case 'thinking':
    case 'confused':
      return `<path d="M${eyeLx - eyeR * 1.3} ${eyeY - eyeR * 1.9} Q${eyeLx} ${eyeY - eyeR * 2.5} ${eyeLx + eyeR * 1.2} ${eyeY - eyeR * 1.7}" fill="none" stroke="${ink}" stroke-width="${strokeW * 0.9}" stroke-linecap="round"/><path d="M${eyeRx - eyeR * 1.2} ${eyeY - eyeR * 2.7} Q${eyeRx} ${eyeY - eyeR * 3.4} ${eyeRx + eyeR * 1.4} ${eyeY - eyeR * 2.3}" fill="none" stroke="${ink}" stroke-width="${strokeW * 0.9}" stroke-linecap="round"/>`;
    case 'confident':
      return `<path d="M${eyeLx - eyeR * 1.3} ${eyeY - eyeR * 2.0} L${eyeLx + eyeR * 1.2} ${eyeY - eyeR * 1.5}" fill="none" stroke="${ink}" stroke-width="${strokeW * 0.95}" stroke-linecap="round"/><path d="M${eyeRx - eyeR * 1.2} ${eyeY - eyeR * 2.5} Q${eyeRx} ${eyeY - eyeR * 3.2} ${eyeRx + eyeR * 1.4} ${eyeY - eyeR * 2.1}" fill="none" stroke="${ink}" stroke-width="${strokeW * 0.95}" stroke-linecap="round"/>`;
    case 'sweat':
    case 'pray':
      return `<path d="M${eyeLx - eyeR * 1.3} ${eyeY - eyeR * 1.7} Q${eyeLx} ${eyeY - eyeR * 2.2} ${eyeLx + eyeR * 1.1} ${eyeY - eyeR * 2.5}" fill="none" stroke="${ink}" stroke-width="${strokeW * 0.85}" stroke-linecap="round"/><path d="M${eyeRx - eyeR * 1.1} ${eyeY - eyeR * 2.5} Q${eyeRx} ${eyeY - eyeR * 2.2} ${eyeRx + eyeR * 1.3} ${eyeY - eyeR * 1.7}" fill="none" stroke="${ink}" stroke-width="${strokeW * 0.85}" stroke-linecap="round"/>`;
    case 'surprised':
    case 'idea':
      return `<path d="M${eyeLx - eyeR * 1.2} ${eyeY - eyeR * 2.6} Q${eyeLx} ${eyeY - eyeR * 3.3} ${eyeLx + eyeR * 1.2} ${eyeY - eyeR * 2.6}" fill="none" stroke="${ink}" stroke-width="${strokeW * 0.9}" stroke-linecap="round"/><path d="M${eyeRx - eyeR * 1.2} ${eyeY - eyeR * 2.6} Q${eyeRx} ${eyeY - eyeR * 3.3} ${eyeRx + eyeR * 1.2} ${eyeY - eyeR * 2.6}" fill="none" stroke="${ink}" stroke-width="${strokeW * 0.9}" stroke-linecap="round"/>`;
    default:
      return `<path d="M${eyeLx - eyeR} ${eyeY - eyeR * 2.1} Q${eyeLx} ${eyeY - eyeR * 2.6} ${eyeLx + eyeR} ${eyeY - eyeR * 2.1}" fill="none" stroke="${ink}" stroke-width="${strokeW * 0.85}" stroke-linecap="round"/>`;
  }
}

function renderMouth(mood: Mood, m: FaceMetrics): string {
  const { r, ink, strokeW } = m;
  const mouthY = r * 0.34;
  switch (mood) {
    case 'happy':
    case 'idea':
      return `<path d="M${-r * 0.26} ${mouthY - r * 0.04} Q0 ${mouthY + r * 0.24} ${r * 0.26} ${mouthY - r * 0.04}" fill="none" stroke="${ink}" stroke-width="${strokeW}" stroke-linecap="round"/>`;
    case 'confident':
      return `<path d="M${-r * 0.2} ${mouthY + r * 0.03} Q${r * 0.06} ${mouthY + r * 0.16} ${r * 0.28} ${mouthY - r * 0.08}" fill="none" stroke="${ink}" stroke-width="${strokeW}" stroke-linecap="round"/>`;
    case 'surprised':
    case 'confused':
      return `<ellipse cx="0" cy="${mouthY + r * 0.04}" rx="${r * 0.11}" ry="${r * 0.14}" fill="${ink}"/>`;
    case 'sweat':
    case 'pray':
      return `<path d="M${-r * 0.18} ${mouthY + r * 0.1} Q0 ${mouthY - r * 0.08} ${r * 0.18} ${mouthY + r * 0.1}" fill="none" stroke="${ink}" stroke-width="${strokeW}" stroke-linecap="round"/>`;
    case 'thinking':
      return `<path d="M${-r * 0.14} ${mouthY + r * 0.06} Q${r * 0.02} ${mouthY} ${r * 0.18} ${mouthY + r * 0.04}" fill="none" stroke="${ink}" stroke-width="${strokeW}" stroke-linecap="round"/>`;
  }
}

function renderMoodProp(mood: Mood, phase: number, m: FaceMetrics): string {
  const { r, strokeW, ink, faceFill, faceShade } = m;
  if (mood === 'confused') {
    const qr = r * 0.28;
    return `<g transform="translate(${-r * 0.82} ${-r * 0.78})"><circle r="${qr + strokeW}" fill="#ffffff"/><circle r="${qr}" fill="#fff8e8" stroke="${ink}" stroke-width="${strokeW * 0.8}"/><text text-anchor="middle" dominant-baseline="central" font-size="${qr * 1.3}" font-weight="800" fill="${ink}">?</text></g>`;
  }
  if (mood === 'sweat') {
    const sx = -r * 0.72;
    const sy = -r * 0.52;
    const d = `M${sx} ${sy - r * 0.24} C${sx + r * 0.16} ${sy} ${sx + r * 0.16} ${sy + r * 0.2} ${sx} ${sy + r * 0.2} C${sx - r * 0.16} ${sy + r * 0.2} ${sx - r * 0.16} ${sy} ${sx} ${sy - r * 0.24} Z`;
    return `<path d="${d}" fill="#38bdf8" stroke="#ffffff" stroke-width="${strokeW * 1.15}"/><path d="${d}" fill="#38bdf8" stroke="${ink}" stroke-width="${strokeW * 0.65}"/>`;
  }
  if (mood === 'idea') {
    const br = r * 0.22;
    const glow = 0.65 + 0.35 * Math.sin(phase * Math.PI * 10);
    return `<g transform="translate(${r * 0.78} ${-r * 0.84})"><circle r="${br * 1.7}" fill="#fde047" opacity="${0.26 * glow}"/><circle r="${br + strokeW * 0.9}" fill="#ffffff"/><circle r="${br}" fill="#fde047" stroke="${ink}" stroke-width="${strokeW * 0.75}"/><rect x="${-br * 0.42}" y="${br * 0.78}" width="${br * 0.84}" height="${br * 0.44}" rx="${br * 0.18}" fill="#94a3b8" stroke="${ink}" stroke-width="${strokeW * 0.65}"/></g>`;
  }
  if (mood === 'thinking') {
    return `<g transform="translate(${-r * 0.42} ${r * 0.76})"><ellipse cx="0" cy="0" rx="${r * 0.28}" ry="${r * 0.19}" fill="#ffffff"/><ellipse cx="0" cy="0" rx="${r * 0.22}" ry="${r * 0.14}" fill="${faceFill}" stroke="${ink}" stroke-width="${strokeW * 0.85}"/></g>`;
  }
  if (mood === 'pray') {
    return `<g transform="translate(0 ${r * 0.78})"><path d="M0 ${-r * 0.32} L${r * 0.26} ${r * 0.24} L${-r * 0.26} ${r * 0.24} Z" fill="#ffffff" stroke="#ffffff" stroke-width="${strokeW * 2.2}" stroke-linejoin="round"/><path d="M0 ${-r * 0.28} L${r * 0.22} ${r * 0.2} L0 ${r * 0.2} Z" fill="${faceFill}" stroke="${ink}" stroke-width="${strokeW * 0.8}" stroke-linejoin="round"/><path d="M0 ${-r * 0.28} L${-r * 0.22} ${r * 0.2} L0 ${r * 0.2} Z" fill="${faceShade}" stroke="${ink}" stroke-width="${strokeW * 0.8}" stroke-linejoin="round"/></g>`;
  }
  return '';
}

function renderFaceMarkup(
  object: Mascot,
  mood: Mood,
  phase: number,
  geom: {
    readonly cx: number;
    readonly cy: number;
    readonly scaleX: number;
    readonly scaleY: number;
    readonly r: number;
  },
): string {
  const { cx, cy, scaleX, scaleY, r } = geom;
  const accent = object.accentColor ?? '#f5b82e';
  const strokeW = Math.max(2.2, r * 0.055);
  const stickerPad = Math.max(5, r * 0.11);
  const ink = '#3b2b1d';
  const faceFill = object.style === 'minimal' ? '#fffdf8' : object.accentColor ? accent : '#ffcf4d';
  const faceShade = object.style === 'minimal' ? '#f3efe6' : '#f0a81e';
  const metrics: FaceMetrics = {
    r,
    strokeW,
    ink,
    eyeLx: -r * 0.3,
    eyeRx: r * 0.28,
    eyeY: -r * 0.06,
    eyeR: r * 0.1,
    faceFill,
    faceShade,
  };
  // 每 ~3.2s 周期自然眨眼一次（仅在非惊讶/非开心闭眼状态下触发）。
  const blinkCycle = (phase * 3.1) % 1;
  const blinking = blinkCycle > 0.92 && blinkCycle < 0.97 && mood !== 'surprised';
  const monocle =
    object.style === 'monocle'
      ? `<circle cx="${metrics.eyeRx}" cy="${metrics.eyeY}" r="${r * 0.31}" fill="#ffffff" fill-opacity="0.26" stroke="#c88a1e" stroke-width="${strokeW * 1.1}"/><path d="M${metrics.eyeRx - r * 0.16} ${metrics.eyeY - r * 0.14} Q${metrics.eyeRx - r * 0.04} ${metrics.eyeY - r * 0.22} ${metrics.eyeRx + r * 0.12} ${metrics.eyeY - r * 0.16}" fill="none" stroke="#ffffff" stroke-width="${strokeW * 0.7}" stroke-linecap="round" opacity="0.75"/><path d="M${metrics.eyeRx + r * 0.31} ${metrics.eyeY + r * 0.06} Q${metrics.eyeRx + r * 0.44} ${metrics.eyeY + r * 0.56} ${metrics.eyeRx + r * 0.26} ${metrics.eyeY + r * 1.02}" fill="none" stroke="#c88a1e" stroke-width="${strokeW * 0.7}" stroke-dasharray="${strokeW * 1.3} ${strokeW * 1.1}" stroke-linecap="round"/>`
      : '';
  const cheeks =
    object.style === 'minimal'
      ? ''
      : `<ellipse cx="${-r * 0.5}" cy="${r * 0.2}" rx="${r * 0.14}" ry="${r * 0.08}" fill="#f97316" opacity="0.28"/><ellipse cx="${r * 0.5}" cy="${r * 0.2}" rx="${r * 0.14}" ry="${r * 0.08}" fill="#f97316" opacity="0.28"/>`;
  return [
    `<g transform="translate(${cx} ${cy}) scale(${scaleX} ${scaleY})">`,
    `<ellipse cx="0" cy="${r * 1.06}" rx="${r * 0.86}" ry="${r * 0.18}" fill="#000000" opacity="0.18"/>`,
    `<circle cx="${r * 0.04}" cy="${r * 0.07}" r="${r + stickerPad}" fill="#000000" opacity="0.16"/>`,
    `<circle cx="0" cy="0" r="${r + stickerPad}" fill="#ffffff"/>`,
    `<circle cx="0" cy="0" r="${r}" fill="${faceFill}" stroke="${ink}" stroke-width="${strokeW}"/>`,
    `<path d="M${-r * 0.72} ${r * 0.56} A${r} ${r} 0 0 0 ${r * 0.86} ${-r * 0.34} A${r * 0.94} ${r * 0.94} 0 0 1 ${-r * 0.72} ${r * 0.56} Z" fill="${faceShade}" opacity="0.45"/>`,
    `<path d="M${-r * 0.62} ${-r * 0.44} Q${-r * 0.24} ${-r * 0.82} ${r * 0.24} ${-r * 0.72}" fill="none" stroke="#ffffff" stroke-width="${strokeW * 1.4}" stroke-linecap="round" opacity="0.52"/>`,
    cheeks,
    renderBrows(mood, metrics),
    renderEyes(mood, blinking, metrics),
    renderMouth(mood, metrics),
    monocle,
    renderMoodProp(mood, phase, metrics),
    '</g>',
  ].join('');
}

/** 绘制 2.5D 白边贴纸风讲解角色：支持 8 种情绪、3 种造型、确定性眨眼与弹性呼吸。 */
export function mascotParts(object: Mascot, ctx: MascotContext): Part[] {
  const { box, font, phase, samples } = ctx;
  const mood = resolveMood(object, samples);
  const hasSpeech = Boolean(object.speech?.trim());
  const hasName = Boolean(object.name?.trim());
  // 为顶部气泡与底部名牌预留干净净空，避免头像贴纸与文字碰撞。
  const speechTop = 0.04;
  const speechHeight = hasSpeech ? 0.22 : 0;
  const nameHeight = hasName ? 0.14 : 0;
  const stageTop = hasSpeech ? speechTop + speechHeight + 0.03 : 0.06;
  const stageHeight = 1 - stageTop - (hasName ? nameHeight + 0.04 : 0.06);
  const stage = slot(box, [0.06, stageTop, 0.88, stageHeight]);
  // 压扁弹起（squash-and-stretch）入场与呼吸浮动，全由片段相位确定性采样。
  const enterSpring = sampleSpring(phase * 1400, { stiffness: 260, damping: 16 });
  const highlight = latest(samples, 'highlight');
  const bouncePulse = highlight ? Math.sin(highlight.progress * Math.PI) * 0.1 : 0;
  const scaleX = clamp(1.16 - 0.16 * enterSpring + bouncePulse * 0.5, 0.82, 1.24);
  const scaleY = clamp(0.84 + 0.16 * enterSpring - bouncePulse * 0.4, 0.8, 1.22);
  const floatY = Math.sin(phase * Math.PI * 4) * Math.min(stage.width, stage.height) * 0.018;
  const r = Math.min(stage.width, stage.height) * 0.36;
  const cx = stage.x + stage.width * 0.5;
  const cy = stage.y + stage.height * 0.52 + floatY;
  const parts: Part[] = [
    {
      kind: 'svg',
      markup: renderFaceMarkup(object, mood, phase, { cx, cy, scaleX, scaleY, r }),
      opacity: 1,
    },
  ];
  if (hasSpeech && object.speech) {
    const bubble = slot(box, [0.06, speechTop, 0.88, speechHeight]);
    parts.push(
      panel(bubble, 'background', 0.96, {
        rx: font * 0.5,
        fillHex: '#fffdf8',
        stroke: 'accent',
        strokeWidth: Math.max(2, font * 0.08),
        strokeOpacity: 0.9,
      }),
      {
        ...fittedLabel(object.speech, bubble, font * 0.95, { weight: 700 }),
        colorHex: '#3b2b1d',
      },
    );
  }
  if (hasName && object.name) {
    parts.push(
      ...pill(object.name, slot(box, [0.16, 1 - nameHeight - 0.02, 0.68, nameHeight]), font * 0.86),
    );
  }
  return parts;
}

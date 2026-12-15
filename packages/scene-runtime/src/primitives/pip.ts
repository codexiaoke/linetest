import type { Box, Part, PreparedObject } from '../core/frame-types.js';
import { dot, fittedLabel, panel, pill, slot } from './parts.js';

type PipObject = Extract<PreparedObject, { kind: 'pip_frame' }>;

function circlePipParts(object: PipObject, box: Box, font: number, pulse: number): Part[] {
  const { title, subtitle, speaker, badge } = object;
  const r = Math.min(box.width * 0.43, box.height * 0.37);
  const center = { x: box.width / 2, y: box.height * 0.44 };
  const parts: Part[] = [
    dot(center, r, 'accent', 0.13 + 0.06 * pulse),
    dot(center, r * 0.955, 'accent', 0.8),
    dot(center, r * 0.94, 'background', 1),
    { ...dot(center, r * 0.91, 'background', 1), gradientTo: 'accent' },
  ];
  if (title) {
    parts.push(
      fittedLabel(
        title,
        { x: center.x - r * 0.74, y: center.y - r * 0.23, width: r * 1.48, height: r * 0.4 },
        font * 1.24,
        { weight: 700 },
      ),
    );
  }
  const status = {
    x: center.x - r * 0.45,
    y: center.y + r * 0.28,
    width: r * 0.9,
    height: r * 0.3,
  };
  if (badge) parts.push(...pill(badge, status, font * 0.72));
  const beacon = { x: center.x + r * 0.69, y: center.y - r * 0.66 };
  parts.push(
    dot(beacon, font * (0.23 + 0.08 * pulse), 'accent', 0.26),
    dot(beacon, font * 0.16, 'accent', 1),
  );
  if (speaker) parts.push(...pill(speaker, slot(box, [0.13, 0.8, 0.74, 0.09]), font));
  if (subtitle) parts.push(fittedLabel(subtitle, slot(box, [0.1, 0.9, 0.8, 0.08]), font));
  return parts;
}

function browserPipParts(object: PipObject, frame: Box, font: number): Part[] {
  const bar = slot(frame, [0.015, 0.014, 0.97, 0.116]);
  const parts: Part[] = [panel(bar, 'background', 0.85, { rx: font * 0.36 })];
  ['#fa736d', '#edbf58', '#58c48a'].forEach((fillHex, i) => {
    parts.push({
      ...dot(
        { x: bar.x + bar.width * (0.035 + i * 0.033), y: bar.y + bar.height / 2 },
        Math.min(font * 0.15, bar.width * 0.011),
        'accent',
        1,
      ),
      fillHex,
    });
  });
  const address = slot(bar, [0.16, 0.14, 0.77, 0.72]);
  parts.push(panel(address, 'foreground', 0.075, { rx: font * 0.4 }));
  if (object.title) parts.push(fittedLabel(object.title, address, font * 0.9, { chrome: true }));
  if (object.subtitle) {
    parts.push(
      fittedLabel(object.subtitle, slot(frame, [0.07, 0.25, 0.86, 0.5]), font * 1.45, {
        weight: 600,
      }),
    );
  }
  return parts;
}

function cardBodyPipParts(object: PipObject, frame: Box, font: number): Part[] {
  const { style, title, subtitle, speaker } = object;
  const parts: Part[] = [];
  if (style === 'device_card') {
    parts.push(panel(slot(frame, [0.08, 0.52, 0.12, 0.009]), 'accent', 0.82));
    if (title) {
      parts.push(
        fittedLabel(title, slot(frame, [0.06, 0.56, 0.88, 0.18]), font * 1.9, {
          align: 'start',
          weight: 700,
        }),
      );
    }
    if (subtitle) {
      parts.push(
        fittedLabel(subtitle, slot(frame, [0.06, 0.76, 0.88, 0.14]), font, { align: 'start' }),
      );
    }
    return parts;
  }
  if (title) {
    parts.push(
      fittedLabel(title, slot(frame, [0.06, 0.21, 0.88, 0.4]), font * 1.55, { weight: 650 }),
    );
  }
  if (!speaker && !subtitle) return parts;
  const strip = slot(frame, [0.035, 0.73, 0.93, 0.235]);
  parts.push(
    panel(strip, 'background', 0.84, { rx: font * 0.4 }),
    panel(slot(strip, [0.022, 0.19, 0.005, 0.62]), 'accent', 1),
  );
  if (speaker) {
    parts.push(
      fittedLabel(speaker, slot(strip, [0.045, 0.07, 0.9, subtitle ? 0.47 : 0.86]), font * 1.08, {
        weight: 700,
        align: 'start',
      }),
    );
  }
  if (subtitle) {
    parts.push(
      fittedLabel(
        subtitle,
        slot(strip, [0.045, speaker ? 0.54 : 0.07, 0.9, speaker ? 0.4 : 0.86]),
        font,
        { align: 'start' },
      ),
    );
  }
  return parts;
}

/** 只绘制外框、内底与传入的身份文字，光环由当前片段进度直接取样。 */
export function pipParts(object: PipObject, box: Box, font: number, phase: number): Part[] {
  const pulse = (1 + Math.cos(phase * Math.PI * 8)) / 2;
  if (object.style === 'circle') return circlePipParts(object, box, font, pulse);
  const frame = slot(box, [0.025, 0.025, 0.95, 0.95]);
  const radius = font * (object.style === 'device_card' ? 1.15 : 0.55);
  const parts: Part[] = [
    panel(frame, 'background', 1, {
      rx: radius,
      stroke: 'accent',
      strokeOpacity: 0.38,
      strokeWidth: font * 0.09,
      gradientTo: 'accent',
    }),
  ];
  if (object.style === 'browser_window') return [...parts, ...browserPipParts(object, frame, font)];
  if (object.badge) {
    parts.push(
      ...pill(
        object.badge,
        slot(frame, [object.style === 'device_card' ? 0.06 : 0.68, 0.045, 0.26, 0.11]),
        font * 0.8,
      ),
    );
  }
  return [...parts, ...cardBodyPipParts(object, frame, font)];
}

import type { FrameElement, FrameViewport, PreparedClip, Box, Ink } from './frame-types.js';
import { relativeBox, safeArea, textEm } from './geometry.js';
import { textPart, panel } from './primitives/parts.js';

export function evaluateSubtitle(
  clip: PreparedClip,
  tick: number,
  layer: Box,
  view: FrameViewport,
  row: number,
): FrameElement[] {
  const relative = tick - clip.timing.range.startTick;
  const runs: { text: string; ink: Ink }[] = [];
  let id = clip.id;
  const payload = clip.payload;
  if (payload.kind === 'narration') {
    let offset = 0;
    for (const word of payload.words) {
      const i = payload.text.indexOf(word.text, offset);
      if (i < 0) continue;
      if (i > offset) runs.push({ text: payload.text.slice(offset, i), ink: 'foreground' });
      runs.push({
        text: word.text,
        ink: relative >= word.startTick && relative < word.endTick ? 'accent' : 'foreground',
      });
      offset = i + word.text.length;
    }
    if (offset < payload.text.length)
      runs.push({ text: payload.text.slice(offset), ink: 'foreground' });
  } else {
    const cue = clip.cues
      .filter((c) => c.atTick <= relative)
      .sort((a, b) => b.atTick - a.atTick)[0];
    if (!cue) return [];
    id = cue.id;
    runs.push({ text: cue.label, ink: 'foreground' });
  }
  if (!runs.length) return [];
  const safe = safeArea(view);
  const band = relativeBox(layer, {
    x: safe.x / view.widthPx,
    y: safe.y / view.heightPx,
    width: safe.width / view.widthPx,
    height: safe.height / view.heightPx,
  });
  const totalEm = runs.reduce((w, r) => w + textEm(r.text), 0);
  // 竖屏或长台词时按安全区可用宽度自动收小字号，避免单行字幕左右被裁切。
  const baseFont = Math.min(Math.min(view.widthPx, view.heightPx) * 0.045, band.height * 0.14);
  const font = Math.min(baseFont, (band.width * 0.92) / Math.max(1, totalEm * 1.06 + 1));
  const height = font * 1.6;
  const width = Math.min(band.width, totalEm * 1.04 * font + font);
  const box = {
    x: band.x + (band.width - width) / 2,
    y: band.y + band.height - (row + 1) * height,
    width,
    height,
  };
  let x = font / 2;
  const parts = runs.map((run) => {
    const part = textPart(run.text, x, font * 0.15, font, run.ink);
    x += part.box.width;
    return part;
  });
  return [
    {
      id,
      kind: 'subtitle',
      box,
      width,
      height,
      opacity: 1,
      actions: [],
      parts: [panel({ x: 0, y: 0, width, height }, 'background', 0.9), ...parts],
    },
  ];
}

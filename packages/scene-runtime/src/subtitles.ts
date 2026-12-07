import type {
  EvaluatedFrame,
  FrameElement,
  FrameViewport,
  PreparedClip,
  Box,
  Ink,
} from './frame-types.js';
import { relativeBox, safeArea, textEm } from './geometry.js';
import { textPart, panel } from './primitives/parts.js';

export function evaluateSubtitle(
  clip: PreparedClip,
  tick: number,
  layer: Box,
  view: FrameViewport,
  row: number,
  subtitleStyle: EvaluatedFrame['theme']['subtitleStyle'] = 'bar',
): FrameElement[] {
  const relative = tick - clip.timing.range.startTick;
  const runs: { text: string; ink: Ink }[] = [];
  let id = clip.id;
  const payload = clip.payload;
  const pill = subtitleStyle === 'pill';
  if (payload.kind === 'narration') {
    if (pill || !payload.words.length) {
      // 圆角胶囊字幕保持纯白统一字色，不做卡拉 OK 式逐词变色过渡。
      if (payload.text) runs.push({ text: payload.text, ink: 'foreground' });
    } else {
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
    }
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
  const baseFont = Math.min(
    Math.min(view.widthPx, view.heightPx) * (pill ? 0.04 : 0.045),
    band.height * 0.14,
  );
  const font = Math.min(
    baseFont,
    (band.width * 0.92) / Math.max(1, totalEm * 1.06 + (pill ? 1.4 : 1)),
  );
  const height = font * (pill ? 1.56 : 1.6);
  const padX = font * (pill ? 0.72 : 0.5);
  const width = Math.min(band.width, totalEm * 1.04 * font + padX * 2);
  const box = {
    x: band.x + (band.width - width) / 2,
    y: band.y + band.height - (row + 1) * (height + (pill && row > 0 ? font * 0.25 : 0)),
    width,
    height,
  };
  let x = padX;
  const parts = runs.map((run) => {
    const part = textPart(run.text, x, (height - font * 1.25) / 2, font, run.ink, 1, {
      ...(pill ? { fontWeight: 600 } : {}),
      ...(pill && run.ink === 'foreground' ? { colorHex: '#f8fafc' } : {}),
    });
    x += part.box.width;
    return part;
  });
  const bg = pill
    ? panel({ x: 0, y: 0, width, height }, 'background', 0.84, {
        rx: height * 0.28,
        fillHex: '#18181b',
        stroke: 'foreground',
        strokeOpacity: 0.14,
        strokeWidth: Math.max(1, font * 0.04),
      })
    : panel({ x: 0, y: 0, width, height }, 'background', 0.9);
  return [
    {
      id,
      kind: 'subtitle',
      box,
      width,
      height,
      opacity: 1,
      actions: [],
      parts: [bg, ...parts],
    },
  ];
}

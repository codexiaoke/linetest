import { expect, it } from 'vitest';
import {
  DEFAULT_WORK_VISUAL_THEME,
  FILM_FONTS,
  FILM_FONT_STACKS,
  FilmFontIdSchema,
  WorkVisualThemeSchema,
} from '../src/index.js';
import { TimelineOpSchema } from '../src/agent/tools/timeline.js';

it('目录、主题与局部样式共用同一组字体 ID，旧名称原样保留', () => {
  const ids = FILM_FONTS.map((font) => font.id);
  expect(FilmFontIdSchema.options).toEqual(ids);
  expect(Object.keys(FILM_FONT_STACKS)).toEqual(ids);
  for (const fontFamily of [...ids, 'serif', 'sans-serif', 'Synthetic Sans']) {
    const theme = { ...DEFAULT_WORK_VISUAL_THEME, fontFamily };
    expect(WorkVisualThemeSchema.parse(theme)).toEqual(theme);
    const op = { op: 'set_style', visualTheme: { fontFamily } };
    expect(TimelineOpSchema.parse(op)).toEqual(op);
  }
  expect(FILM_FONT_STACKS['smiley-sans']).toContain('noto-sans-sc');
  expect(Object.isFrozen(FILM_FONT_STACKS)).toBe(true);
});

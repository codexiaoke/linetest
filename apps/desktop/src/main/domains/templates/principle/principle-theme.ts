/**
 * 原理模板高对比度语义调色板派生模块，同时覆盖暗底与亮底作品主题。
 */

import { clampNum, type PrinciplePalette } from './principle-types.js';

function parseHexRgb(hex: string, fallback: [number, number, number]): [number, number, number] {
  const clean = typeof hex === 'string' ? hex.trim().replace(/^#/, '') : '';
  if (clean.length === 3) {
    const [c0, c1, c2] = [clean.charAt(0), clean.charAt(1), clean.charAt(2)];
    const rgb: [number, number, number] = [
      parseInt(c0 + c0, 16),
      parseInt(c1 + c1, 16),
      parseInt(c2 + c2, 16),
    ];
    if (rgb.every((n) => !Number.isNaN(n))) return rgb;
  }
  if (clean.length >= 6) {
    const rgb: [number, number, number] = [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
    if (rgb.every((n) => !Number.isNaN(n))) return rgb;
  }
  return fallback;
}

function rgbToHex(r: number, g: number, b: number): string {
  const ch = (n: number) =>
    Math.round(clampNum(n, 0, 255))
      .toString(16)
      .padStart(2, '0');
  return `#${ch(r)}${ch(g)}${ch(b)}`;
}

function mixHexColor(a: string, b: string, ratio: number): string {
  const [ar, ag, ab] = parseHexRgb(a, [11, 16, 27]);
  const [br, bg, bb] = parseHexRgb(b, [248, 250, 252]);
  const p = clampNum(ratio, 0, 1);
  return rgbToHex(ar + (br - ar) * p, ag + (bg - ag) * p, ab + (bb - ab) * p);
}

function rgbaColor(hex: string, alpha: number): string {
  const [r, g, b] = parseHexRgb(hex, [56, 189, 248]);
  return `rgba(${r}, ${g}, ${b}, ${clampNum(alpha, 0, 1).toFixed(3)})`;
}

function deriveThemeSurfaces(
  background: string,
  foreground: string,
  accent: string,
  dark: boolean,
) {
  if (dark) {
    return {
      bgTop: mixHexColor(background, accent, 0.08),
      bgBottom: mixHexColor(background, '#04070d', 0.32),
      muted: mixHexColor(background, foreground, 0.68),
      subtle: mixHexColor(background, foreground, 0.44),
      accentSoft: rgbaColor(accent, 0.16),
      accentBorder: rgbaColor(accent, 0.82),
      panel: mixHexColor(background, '#dbeafe', 0.085),
      panelAlt: mixHexColor(background, '#dbeafe', 0.14),
      edge: mixHexColor(background, foreground, 0.28),
    };
  }
  return {
    bgTop: mixHexColor(background, '#ffffff', 0.35),
    bgBottom: mixHexColor(background, foreground, 0.03),
    muted: mixHexColor(background, foreground, 0.62),
    subtle: mixHexColor(background, foreground, 0.46),
    accentSoft: rgbaColor(accent, 0.12),
    accentBorder: rgbaColor(accent, 0.74),
    panel: mixHexColor(background, '#ffffff', 0.72),
    panelAlt: mixHexColor(background, foreground, 0.055),
    edge: mixHexColor(background, foreground, 0.22),
  };
}

function deriveSemanticTones(dark: boolean) {
  const tones = dark
    ? {
        positive: '#4ade80',
        negative: '#fb7185',
        warning: '#fbbf24',
        info: '#60a5fa',
        softAlpha: 0.17,
        warnAlpha: 0.18,
      }
    : {
        positive: '#15803d',
        negative: '#dc2626',
        warning: '#b45309',
        info: '#2563eb',
        softAlpha: 0.11,
        warnAlpha: 0.12,
      };
  return {
    positive: tones.positive,
    positiveSoft: rgbaColor(tones.positive, tones.softAlpha),
    negative: tones.negative,
    negativeSoft: rgbaColor(tones.negative, tones.softAlpha),
    warning: tones.warning,
    warningSoft: rgbaColor(tones.warning, tones.warnAlpha),
    info: tones.info,
    infoSoft: rgbaColor(tones.info, tones.warnAlpha),
  };
}

/** 从作品成片主题派生高对比度语义色板，同时覆盖暗底与亮底主题。 */
export function derivePrincipleTheme(theme: {
  readonly background: string;
  readonly foreground: string;
  readonly accent: string;
  readonly fontFamily?: string;
}): PrinciplePalette {
  const [br, bg, bb] = parseHexRgb(theme.background, [11, 16, 27]);
  const luma = (0.2126 * br + 0.7152 * bg + 0.0722 * bb) / 255;
  const dark = luma < 0.46;
  const defaultFonts = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
  return {
    dark,
    bg: theme.background,
    ink: theme.foreground,
    accent: theme.accent,
    ...deriveThemeSurfaces(theme.background, theme.foreground, theme.accent, dark),
    ...deriveSemanticTones(dark),
    fontFamily: theme.fontFamily ? `${theme.fontFamily}, ${defaultFonts}` : defaultFonts,
  };
}

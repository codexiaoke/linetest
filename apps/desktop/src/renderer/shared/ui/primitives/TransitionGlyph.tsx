import type { ReactNode } from 'react';
import type { TransitionSpec } from '@linetest/contracts';

/** 时间轴接缝与拖放预览共用的紧凑转场矢量图标，与左侧转场库示意图一一对应。 */
export function TransitionGlyph({ kind }: { kind: TransitionSpec['kind'] }) {
  return (
    <svg
      viewBox="0 0 22 14"
      width={16}
      height={11}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {GLYPHS[kind]}
    </svg>
  );
}

const GLYPHS: Record<TransitionSpec['kind'], ReactNode> = {
  fade: (
    <>
      <rect x="2" y="2.5" width="10" height="9" rx="2" fill="currentColor" fillOpacity=".18" />
      <rect
        x="10"
        y="2.5"
        width="10"
        height="9"
        rx="2"
        fill="currentColor"
        fillOpacity=".28"
        strokeDasharray="2.2 1.6"
      />
    </>
  ),
  cut: (
    <>
      <rect x="2" y="2.5" width="7" height="9" rx="1.6" fill="currentColor" fillOpacity=".16" />
      <rect x="13" y="2.5" width="7" height="9" rx="1.6" fill="currentColor" fillOpacity=".28" />
      <path d="M11 1.5v11" strokeWidth="1.7" />
    </>
  ),
  push: (
    <>
      <rect x="2" y="3" width="7.5" height="8" rx="1.5" opacity=".55" />
      <rect x="12.5" y="3" width="7.5" height="8" rx="1.5" fill="currentColor" fillOpacity=".24" />
      <path d="M8 7h6.5m-2.3-2.2L14.5 7l-2.3 2.2" strokeWidth="1.6" />
    </>
  ),
  slide: (
    <>
      <rect x="2" y="3" width="11.5" height="8" rx="1.5" opacity=".45" />
      <rect x="8.5" y="3" width="11.5" height="8" rx="1.5" fill="var(--ui-panel)" />
      <rect
        x="8.5"
        y="3"
        width="11.5"
        height="8"
        rx="1.5"
        fill="currentColor"
        fillOpacity=".22"
        stroke="none"
      />
      <path d="M11.5 7h5.5m-2-2 2 2-2 2" strokeWidth="1.5" />
    </>
  ),
  wipe: (
    <>
      <rect x="2.5" y="2.5" width="17" height="9" rx="2" opacity=".5" />
      <path
        d="M11 2.5h6.5a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H11v-9z"
        fill="currentColor"
        fillOpacity=".26"
      />
      <path d="M11 1.5v11M8.2 7H11" strokeWidth="1.6" />
    </>
  ),
  semantic_morph: (
    <>
      <rect x="2" y="3.5" width="6.5" height="7" rx="1.5" fill="currentColor" fillOpacity=".2" />
      <circle cx="16.5" cy="7" r="3.5" fill="currentColor" fillOpacity=".26" />
      <path d="M9.5 7h3m-1.4-1.6L12.5 7l-1.4 1.6" strokeWidth="1.4" />
    </>
  ),
  zoom_dissolve: (
    <>
      <rect x="2" y="2.5" width="18" height="9" rx="2" opacity=".45" />
      <rect x="6" y="4.5" width="10" height="5" rx="1.2" fill="currentColor" fillOpacity=".28" />
      <path d="M6 5 3 2m13 7 3 3" />
    </>
  ),
  light_leak: (
    <>
      <path d="M2 12a10 10 0 0 1 10-10M5 12a7 7 0 0 1 7-7" />
      <path d="M8 12a4 4 0 0 1 4-4m4-3 2-2m-1 6h3" opacity=".55" />
    </>
  ),
  whip_pan: <path d="M2 4h10M1 7h16M4 10h8m3-8 5 5-5 5" />,
  blur_dissolve: (
    <>
      <circle cx="7" cy="7" r="5" strokeDasharray="1 2" opacity=".6" />
      <circle cx="14" cy="7" r="4" fill="currentColor" fillOpacity=".24" />
    </>
  ),
  film_flash: (
    <path
      d="m11 1 1.8 4.3L18 7l-5.2 1.7L11 13 9.2 8.7 4 7l5.2-1.7Z"
      fill="currentColor"
      fillOpacity=".36"
    />
  ),
  zoom_through: (
    <>
      <rect x="2" y="2.5" width="18" height="9" rx="2" opacity=".38" />
      <rect x="6" y="4.5" width="10" height="5" rx="1.2" fill="currentColor" fillOpacity=".24" />
      <path d="M3 3.5 6.5 5M19 3.5 15.5 5M3 10.5 6.5 9M19 10.5 15.5 9" />
    </>
  ),
  dip_black: (
    <>
      <rect x="2" y="2.5" width="18" height="9" rx="2" opacity=".45" />
      <rect
        x="8.5"
        y="2.5"
        width="5"
        height="9"
        fill="currentColor"
        fillOpacity=".55"
        stroke="none"
      />
      <path d="M3 4l5 5m6 0 5-5" />
    </>
  ),
  dip_white: (
    <>
      <rect x="2" y="2.5" width="18" height="9" rx="2" fill="currentColor" fillOpacity=".22" />
      <rect x="8.5" y="2.5" width="5" height="9" fill="var(--ui-panel)" stroke="currentColor" />
      <path d="M3 10l5-5m6 0 5 5" />
    </>
  ),
  coarse_cut: (
    <>
      <rect x="3" y="3" width="4" height="4" fill="currentColor" fillOpacity=".4" />
      <rect x="9" y="7" width="4" height="4" fill="currentColor" fillOpacity=".6" />
      <rect x="15" y="3" width="4" height="4" fill="currentColor" fillOpacity=".3" />
    </>
  ),
  split_seam: (
    <>
      <rect x="2" y="2.5" width="18" height="9" rx="2" opacity=".45" />
      <path
        d="M8.5 2.5Q7 7 8.5 11.5L13.5 11.5Q15 7 13.5 2.5Z"
        fill="currentColor"
        fillOpacity=".3"
      />
    </>
  ),
  moving_bands: (
    <>
      <path d="M2 4h12M6 7h14M3 10h13" strokeWidth="1.7" />
    </>
  ),
};

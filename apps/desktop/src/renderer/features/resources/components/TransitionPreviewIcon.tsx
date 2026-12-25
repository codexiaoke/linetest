import type { ReactNode } from 'react';
import type { TRANSITIONS } from '../../../shared/model';

const TRANSITION_PREVIEWS: Record<keyof typeof TRANSITIONS, ReactNode> = {
  fade: (
    <>
      <rect x="16" y="8" width="32" height="22" rx="3.5" fill="currentColor" fillOpacity=".14" />
      <rect
        x="40"
        y="8"
        width="32"
        height="22"
        rx="3.5"
        fill="currentColor"
        fillOpacity=".24"
        strokeDasharray="3 2"
      />
    </>
  ),
  cut: (
    <>
      <rect x="16" y="8" width="25" height="22" rx="3" fill="currentColor" fillOpacity=".14" />
      <rect x="47" y="8" width="25" height="22" rx="3" fill="currentColor" fillOpacity=".24" />
      <path d="M44 5v28" strokeWidth="2" />
    </>
  ),
  push: (
    <>
      <rect x="16" y="9" width="26" height="20" rx="3" opacity=".45" />
      <rect x="46" y="9" width="26" height="20" rx="3" fill="currentColor" fillOpacity=".2" />
      <path d="M36 19h16m-4-4 4 4-4 4" strokeWidth="1.9" />
    </>
  ),
  slide: (
    <>
      <rect x="16" y="9" width="40" height="20" rx="3" opacity=".4" />
      <rect x="34" y="9" width="38" height="20" rx="3" fill="var(--ui-panel)" />
      <rect
        x="34"
        y="9"
        width="38"
        height="20"
        rx="3"
        fill="currentColor"
        fillOpacity=".2"
        stroke="none"
      />
      <path d="M46 19h14m-4-4 4 4-4 4" />
    </>
  ),
  wipe: (
    <>
      <rect x="18" y="8" width="52" height="22" rx="3.5" opacity=".45" />
      <path
        d="M44 8h22.5a3.5 3.5 0 0 1 3.5 3.5v15a3.5 3.5 0 0 1-3.5 3.5H44V8z"
        fill="currentColor"
        fillOpacity=".22"
      />
      <path d="M44 6v26m-5-13 5 0" strokeWidth="1.9" />
    </>
  ),
  semantic_morph: (
    <>
      <rect x="17" y="11" width="16" height="16" rx="3" fill="currentColor" fillOpacity=".18" />
      <circle cx="63" cy="19" r="8" fill="currentColor" fillOpacity=".22" />
      <path d="M36 19h15m-3-3.5 3.5 3.5-3.5 3.5" strokeDasharray="2.5 2" />
    </>
  ),
  zoom_dissolve: (
    <>
      <rect x="18" y="8" width="52" height="22" rx="3.5" opacity=".4" />
      <rect x="28" y="12" width="32" height="14" rx="2.5" fill="currentColor" fillOpacity=".24" />
      <path d="M25 15l-5-5m0 4v-4h4m39 13 5 5m-4 0h4v-4" />
    </>
  ),
  light_leak: (
    <>
      <rect x="18" y="8" width="52" height="22" rx="3" opacity=".4" />
      <path d="M22 28q2-16 21-18M27 28q1-11 15-14M32 28q2-7 9-9" />
      <path d="M48 12q12 1 17 12m-12-13q8 0 12 6" opacity=".52" />
    </>
  ),
  whip_pan: (
    <>
      <path d="M16 12h31M12 19h45M20 26h27" opacity=".55" />
      <path d="m50 8 14 11-14 11m11-19 10 8-10 8" />
    </>
  ),
  blur_dissolve: (
    <>
      <circle cx="32" cy="19" r="12" strokeDasharray="2 3" opacity=".45" />
      <circle cx="39" cy="19" r="9" opacity=".5" />
      <circle cx="51" cy="19" r="7" fill="currentColor" fillOpacity=".22" />
    </>
  ),
  film_flash: (
    <>
      <rect x="18" y="8" width="52" height="22" rx="3" opacity=".4" />
      <path
        d="m44 5 3.5 10 11 4-11 3.5L44 33l-3.5-10.5L30 19l10.5-4Z"
        fill="currentColor"
        fillOpacity=".32"
      />
    </>
  ),
  zoom_through: (
    <>
      <rect x="18" y="7" width="52" height="24" rx="4" opacity=".35" />
      <rect x="28" y="11" width="32" height="16" rx="3" fill="currentColor" fillOpacity=".18" />
      <path d="M22 10 30 14m36-4-8 4M22 28l8-4m36 4-8-4" />
    </>
  ),
  dip_black: (
    <>
      <rect x="18" y="8" width="52" height="22" rx="3.5" opacity=".45" />
      <rect
        x="37"
        y="8"
        width="14"
        height="22"
        fill="currentColor"
        fillOpacity=".5"
        stroke="none"
      />
      <path d="M23 13l12 10m18 0 12-10" />
    </>
  ),
  dip_white: (
    <>
      <rect x="18" y="8" width="52" height="22" rx="3.5" fill="currentColor" fillOpacity=".2" />
      <rect x="37" y="8" width="14" height="22" fill="var(--ui-panel)" stroke="currentColor" />
      <path d="M23 25l12-11m18 0 12 11" />
    </>
  ),
  coarse_cut: (
    <>
      <rect x="18" y="8" width="52" height="22" rx="3.5" opacity=".4" />
      <rect x="32" y="11" width="8" height="8" fill="currentColor" fillOpacity=".35" />
      <rect x="40" y="19" width="8" height="8" fill="currentColor" fillOpacity=".5" />
      <rect x="48" y="11" width="8" height="8" fill="currentColor" fillOpacity=".25" />
    </>
  ),
  split_seam: (
    <>
      <rect x="18" y="8" width="52" height="22" rx="3.5" opacity=".4" />
      <path d="M36 8Q31 19 36 30L52 30Q57 19 52 8Z" fill="currentColor" fillOpacity=".24" />
      <path d="M29 19h-7m3-3-3 3 3 3m34-3h7m-3-3 3 3-3 3" />
    </>
  ),
  moving_bands: (
    <>
      <rect x="18" y="9" width="44" height="5" rx="1.5" fill="currentColor" fillOpacity=".18" />
      <rect x="26" y="16.5" width="44" height="5" rx="1.5" fill="currentColor" fillOpacity=".32" />
      <rect x="20" y="24" width="44" height="5" rx="1.5" fill="currentColor" fillOpacity=".22" />
    </>
  ),
};

/** 转场卡片的矢量示意图，表达前后两段画面的衔接方式。 */
export function TransitionPreviewIcon({ kind }: { kind: keyof typeof TRANSITIONS }) {
  return (
    <svg
      viewBox="0 0 88 38"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {TRANSITION_PREVIEWS[kind]}
    </svg>
  );
}

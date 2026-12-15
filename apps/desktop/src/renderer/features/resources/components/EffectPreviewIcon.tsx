import type { ReactNode } from 'react';
import type { EffectPresetKind } from '../../../shared/model';

/** 三块并排色样依次表示暗部、中间调和高光，随工作台的明暗主题取色。 */
function gradeSwatches(shadow: string, midtone: string, highlight: string): ReactNode {
  return (
    <g stroke="none">
      {[shadow, midtone, highlight].map((token, index) => (
        <rect
          key={token}
          x={15 + 20 * index}
          y="8"
          width="18"
          height="22"
          rx="3"
          fill={`var(--ui-${token})`}
        />
      ))}
    </g>
  );
}

const EFFECT_PREVIEWS: Record<EffectPresetKind, ReactNode> = {
  grade_coastal_film: gradeSwatches('accent', 'main-track', 'warning'),
  grade_golden_hour: gradeSwatches('danger', 'warning', 'main-track'),
  grade_fuji_fresh: gradeSwatches('main-track', 'success', 'muted'),
  grade_cinematic_teal: gradeSwatches('success', 'accent', 'warning'),
  grade_night_glow: gradeSwatches('audio', 'overlay', 'accent'),
  zoom: (
    <>
      <rect x="18" y="6" width="52" height="26" rx="4" opacity=".35" />
      <rect
        x="29"
        y="11"
        width="30"
        height="16"
        rx="3"
        fill="currentColor"
        fillOpacity=".15"
        strokeDasharray="3 2"
      />
      <path d="M22 10l5 4m39-4-5 4M22 28l5-4m39 4-5-4" />
    </>
  ),
  focus: (
    <>
      <rect x="18" y="6" width="52" height="26" rx="4" fill="currentColor" fillOpacity=".14" />
      <circle cx="44" cy="19" r="9" fill="var(--ui-panel)" strokeWidth="1.9" />
      <circle cx="44" cy="19" r="3.5" fill="currentColor" stroke="none" opacity=".5" />
    </>
  ),
  cursor: (
    <>
      <path d="M18 28c10-2 15-15 26-14" strokeDasharray="3 3" opacity=".65" />
      <circle cx="52" cy="17" r="7.5" opacity=".3" />
      <circle cx="52" cy="17" r="4" opacity=".6" />
      <path d="M51 15l9 4-4 1.5-1.5 4.5-3.5-10z" fill="currentColor" fillOpacity=".35" />
    </>
  ),
  annotation: (
    <>
      <path d="M23 19h42" opacity=".35" />
      <ellipse cx="44" cy="19" rx="22" ry="10" strokeDasharray="4 2.5" strokeWidth="1.9" />
      <path d="M57 11l6-4" />
    </>
  ),
  highlighter: (
    <>
      <path d="M19 24h39l4-8H23z" fill="currentColor" fillOpacity=".4" stroke="none" />
      <path d="M22 20h28m7-7 7-9 6 5-7 9-8 3zM58 12l6 5" />
    </>
  ),
  brace: (
    <>
      <path d="M32 5q-6 0-6 5v4q0 5-6 5 6 0 6 5v4q0 5 6 5m24-28q6 0 6 5v4q0 5 6 5-6 0-6 5v4q0 5-6 5" />
      <path d="M35 15h18m-18 7h12" opacity=".55" />
    </>
  ),
  stamp: (
    <g transform="rotate(-10 44 19)">
      <rect x="23" y="8" width="42" height="22" rx="3" strokeWidth="2.3" />
      <rect x="26" y="11" width="36" height="16" rx="1" opacity=".55" />
      <path d="m34 19 5 4 10-9m4 4h5m-5 4h5" />
    </g>
  ),
  privacy: (
    <>
      <rect x="20" y="6" width="48" height="26" rx="4" opacity=".4" />
      <g fill="currentColor" stroke="none">
        {[28, 36, 44, 52].map((x, i) => (
          <g key={x}>
            <rect x={x} y="12" width="6" height="6" rx="1" opacity={i % 2 ? 0.45 : 0.2} />
            <rect x={x} y="20" width="6" height="6" rx="1" opacity={i % 2 ? 0.2 : 0.45} />
          </g>
        ))}
      </g>
    </>
  ),
  gain: (
    <>
      <path d="M15 25v-6m6 8V13m6 15V10m6 16V15m6 11v-8" opacity=".45" strokeWidth="2.1" />
      <path d="M47 26V14m6 14V8m6 20V11m6 15V16m6 9v-5" strokeWidth="2.1" />
      <path d="M44 7v24" strokeDasharray="2 2.5" opacity=".5" />
    </>
  ),
};

/** 片段特效卡片的矢量示意图，按语义展示运镜、标注、遮挡与增益。 */
export function EffectPreviewIcon({ kind }: { kind: EffectPresetKind }) {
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
      {EFFECT_PREVIEWS[kind]}
    </svg>
  );
}

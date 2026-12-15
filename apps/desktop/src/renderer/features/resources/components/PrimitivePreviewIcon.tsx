import type { ReactNode } from 'react';
import type { ElementClipKind } from '../../../shared/model';

/** 卡片上的矢量示意随工作台主题着色，不使用成片的色板或渲染器。 */
export function PrimitivePreviewIcon({ kind }: { kind: ElementClipKind }) {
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
      {PRIMITIVE_PREVIEWS[kind]}
    </svg>
  );
}

const PRIMITIVE_PREVIEWS: Record<ElementClipKind, ReactNode> = {
  code_stepper: (
    <>
      <rect x="18" y="4" width="52" height="30" rx="4" opacity=".65" />
      <path d="M18 12h52" opacity=".5" />
      <path d="M23 8h.1m4 0h.1m4 0h.1" strokeWidth="2.3" />
      <path d="M25 17h11m4 0h12m-23 5h10m4 0h16m-34 5h17" />
    </>
  ),
  terminal_box: (
    <>
      <rect x="18" y="5" width="52" height="28" rx="4" opacity=".65" />
      <path d="M34 13h-5a3 3 0 0 0 0 6h2a3 3 0 0 1 0 6h-6m5-14v16m9-3h8" strokeWidth="2" />
    </>
  ),
  diagram_graph: (
    <>
      <path d="M31 19h9q4 0 4-4v-1q0-4 4-4h8m-16 9q4 0 4 4v1q0 4 4 4h8" />
      <rect x="14" y="13" width="17" height="12" rx="3" fill="currentColor" fillOpacity=".16" />
      <rect x="56" y="5" width="17" height="10" rx="3" />
      <rect x="56" y="23" width="17" height="10" rx="3" />
    </>
  ),
  callout_card: (
    <>
      <rect
        x="17"
        y="6"
        width="54"
        height="26"
        rx="4"
        fill="currentColor"
        fillOpacity=".07"
        opacity=".7"
      />
      <path d="M23 12v14" strokeWidth="3" />
      <path d="M30 14h23m-23 6h32m-32 5h19" />
    </>
  ),
  math_formula: (
    <>
      <path d="M43 10H29l9 9-9 9h14m6-6 6-7m-6 0 6 7" strokeWidth="2.2" />
      <path d="M45 5h3m-3 28h3m11-22q3-3 4 0l-4 4h5" />
    </>
  ),
  queue_track: (
    <>
      <path d="M10 19h67m-4-4 4 4-4 4" opacity=".7" />
      {[16, 35, 54].map((x, i) => (
        <g key={x}>
          <rect x={x} y="11" width="14" height="16" rx="3" fill="var(--ui-panel)" />
          <rect
            x={x}
            y="11"
            width="14"
            height="16"
            rx="3"
            fill="currentColor"
            stroke="none"
            opacity={0.28 - i * 0.1}
          />
        </g>
      ))}
    </>
  ),
  matrix_grid: (
    <>
      <path d="M30 6h-4v26h4m28-26h4v26h-4" opacity=".7" />
      <g fill="currentColor">
        <rect x="33" y="7" width="9" height="9" rx="1.5" fillOpacity=".45" />
        <rect x="46" y="7" width="9" height="9" rx="1.5" fillOpacity=".08" />
        <rect x="33" y="21" width="9" height="9" rx="1.5" fillOpacity=".08" />
        <rect x="46" y="21" width="9" height="9" rx="1.5" fillOpacity=".45" />
      </g>
    </>
  ),
  narration: (
    <>
      <rect x="16" y="5" width="56" height="28" rx="4" opacity=".55" />
      <rect
        x="22"
        y="22"
        width="44"
        height="7"
        rx="2.5"
        fill="currentColor"
        fillOpacity=".22"
        stroke="none"
      />
      <path d="M26 25.5h15m5 0h16" strokeWidth="1.9" />
      <path d="M26 12h12m5 0h8" opacity=".4" />
    </>
  ),
  data_chart: (
    <>
      <path d="M18 29h52M18 9v20m6-13 17-9 16 3 10-6" opacity=".6" />
      <rect x="24" y="20" width="8" height="9" rx="1.5" fill="currentColor" fillOpacity=".24" />
      <rect x="38" y="13" width="8" height="16" rx="1.5" fill="currentColor" fillOpacity=".42" />
      <rect x="52" y="16" width="8" height="13" rx="1.5" fill="currentColor" fillOpacity=".24" />
    </>
  ),
  quote_card: (
    <>
      <rect x="16" y="7" width="56" height="24" rx="4" fill="currentColor" fillOpacity=".08" />
      <path d="M23 20v-4q0-3 4-4m-4 8h4v-4h-4m8 4v-4q0-3 4-4m-4 8h4v-4h-4M41 14h22m-22 5h17m-5 7h10" />
    </>
  ),
  compare_table: (
    <>
      <rect x="16" y="7" width="56" height="24" rx="3" opacity=".55" />
      <path d="M16 14h56m-56 8h56M38 7v24M55 7v24" opacity=".55" />
      <rect
        x="55"
        y="14"
        width="17"
        height="17"
        fill="currentColor"
        fillOpacity=".22"
        stroke="none"
      />
    </>
  ),
  metric_hud: (
    <>
      <rect x="16" y="7" width="56" height="24" rx="4" opacity=".45" />
      <path d="M22 24l6-7 5 3 9-9m8 3h14m-14 6h10m-10 5h6" strokeWidth="2.1" />
    </>
  ),
  pip_frame: (
    <>
      <rect x="16" y="7" width="56" height="24" rx="4" opacity=".45" />
      <path d="M21 24l8-9 6 7 4-4 6 6" opacity=".6" />
      <rect x="48" y="11" width="19" height="13" rx="3" fill="currentColor" fillOpacity=".26" />
    </>
  ),
  mascot_badge: (
    <>
      <circle cx="44" cy="20" r="12" fill="currentColor" fillOpacity=".16" />
      <circle cx="39.5" cy="18" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="48.5" cy="18" r="4" />
      <circle cx="48.5" cy="18" r="1.3" fill="currentColor" stroke="none" />
      <path d="M40 24q4 3 8 0" />
    </>
  ),
  kanban_board: (
    <>
      <rect x="15" y="7" width="17" height="24" rx="3" opacity=".55" />
      <rect x="35.5" y="7" width="17" height="24" rx="3" fill="currentColor" fillOpacity=".16" />
      <rect x="56" y="7" width="17" height="24" rx="3" opacity=".55" />
      <path d="M18 13h11M38.5 13h11M59 13h11" strokeWidth="2.2" />
    </>
  ),
};

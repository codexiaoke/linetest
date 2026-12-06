import type { ClipKind } from './clip-factory';

/** 卡片上的矢量示意随工作台主题着色，不使用成片的色板或渲染器。 */
export function PrimitivePreviewIcon({ kind }: { kind: ClipKind }) {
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
      {PREVIEWS[kind]}
    </svg>
  );
}

const PREVIEWS = {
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
      <path d="M11 19h66" opacity=".3" />
      <path
        d="M17 17v4m5-10v16m5-12v8m5-16v24m5-20v16m5-12v8m5-18v28m5-20v12m5-16v20m5-14v8m5-12v16m5-10v4"
        strokeWidth="2.5"
      />
    </>
  ),
};

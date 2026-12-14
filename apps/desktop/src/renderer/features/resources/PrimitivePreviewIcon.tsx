import type { SceneTemplateId } from '@linetest/contracts';
import type { EffectPresetKind, ElementClipKind, TRANSITIONS } from '../../shared/model';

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
      {PREVIEWS[kind]}
    </svg>
  );
}

/** 舞台预览以线稿区分立体几何与二维蓝图，颜色继承卡片主题。 */
export function SceneTemplatePreviewIcon({ kind }: { kind: SceneTemplateId }) {
  return (
    <svg
      viewBox="0 0 88 38"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {kind === 'three_hero_stage' ? (
        <>
          <ellipse cx="44" cy="26" rx="31" ry="6" opacity=".4" />
          <path d="m44 4 13 7v13l-13 8-13-8V11z" fill="currentColor" fillOpacity=".15" />
          <path d="m31 11 13 8 13-8m-13 8v13" />
          <path d="M17 24c-8 6 22 13 51 4" strokeWidth="2.3" />
        </>
      ) : kind === 'canvas_corkboard_stage' ? (
        <>
          <rect x="14" y="6" width="60" height="24" rx="3" opacity=".35" />
          <path d="M44 14v17M34 31h20" />
          <path d="M25 18l38-5" strokeWidth="1.9" />
          <path d="M21 25h8M59 20h8" strokeWidth="1.8" />
        </>
      ) : kind === 'canvas_wish_pond_stage' ? (
        <>
          <path d="M20 9a5 5 0 1 0 6 6 4 4 0 1 1-6-6Z" fill="currentColor" fillOpacity=".4" />
          <ellipse cx="42" cy="27" rx="18" ry="5" fill="currentColor" fillOpacity=".18" />
          <ellipse cx="42" cy="27" rx="10" ry="2.4" opacity=".6" />
          <rect x="61" y="10" width="15" height="20" rx="2" opacity=".65" />
          <path d="M64 15h9M64 20h9M64 25h9" opacity=".5" />
        </>
      ) : kind === 'canvas_chapter_title' ? (
        <>
          <circle cx="44" cy="11" r="4.5" fill="currentColor" fillOpacity=".2" />
          <path d="M24 22h40" strokeWidth="2.4" />
          <path d="M32 28h24" opacity=".6" />
        </>
      ) : kind === 'canvas_metric_hero' ? (
        <>
          <rect x="13" y="8" width="27" height="22" rx="3" opacity=".45" />
          <rect x="48" y="8" width="27" height="22" rx="3" fill="currentColor" fillOpacity=".14" />
          <path d="M18 24h17" opacity=".55" strokeWidth="2" />
          <path d="M53 24h10" strokeWidth="2.4" />
          <path d="M18 16h12M53 16h15" />
        </>
      ) : kind === 'canvas_flow_pipeline' ? (
        <>
          <rect x="10" y="13" width="14" height="12" rx="2.5" />
          <rect
            x="37"
            y="13"
            width="14"
            height="12"
            rx="2.5"
            fill="currentColor"
            fillOpacity=".16"
          />
          <rect x="64" y="13" width="14" height="12" rx="2.5" />
          <path d="M24 19h13M51 19h13" />
          <circle cx="30.5" cy="19" r="1.8" fill="currentColor" />
          <circle cx="57.5" cy="19" r="1.8" fill="currentColor" />
        </>
      ) : kind === 'overlay_keyword_pop' ? (
        <>
          <path d="M8 30h70" opacity=".3" />
          <rect x="39" y="5" width="38" height="18" rx="4" fill="currentColor" fillOpacity=".12" />
          <path d="M45 10v9m5-6h20m-20 5h12" />
          <path d="m33 12-4-2m6 9-5 2" opacity=".65" />
        </>
      ) : kind === 'overlay_talking_callout' ? (
        <>
          <circle cx="28" cy="13" r="5" opacity=".6" />
          <path d="M16 30c0-13 24-13 24 0" opacity=".6" />
          <rect x="47" y="5" width="28" height="27" rx="4" fill="currentColor" fillOpacity=".12" />
          <path d="M52 11h17m-17 7h2m4 0h10m-16 7h2m4 0h8" />
        </>
      ) : kind === 'overlay_vlog_title' ? (
        <>
          <path d="M9 13V5h13m44 0h13v8M9 25v8h13m44 0h13v-8" opacity=".45" />
          <path d="M38 9h12m-21 6h13m-6.5 0v9m8-1 4.5-9 4.5 9m-7-3h5" />
          <path d="M34 28h20" opacity=".65" />
        </>
      ) : kind === 'overlay_location_stamp' ? (
        <>
          <path d="M17 7v24" strokeWidth="2.4" />
          <circle cx="25" cy="11" r="1.2" fill="currentColor" />
          <path d="M30 11h12m-18 9h37m-37 6h21" />
        </>
      ) : kind === 'overlay_letterbox_caption' ? (
        <>
          <rect x="8" y="4" width="72" height="30" rx="2" opacity=".5" />
          <path d="M9 5h70v4H9zM9 28h70v5H9z" fill="currentColor" fillOpacity=".32" />
          <path d="m18 24 10-8 6 5 7-6 12 9" opacity=".6" />
          <path d="M35 30.5h18m14 0h5" />
        </>
      ) : kind === 'overlay_camera_rec' ? (
        <>
          <path d="M9 14V6h12m46 0h12v8M9 24v8h12m46 0h12v-8" />
          <circle cx="18" cy="13" r="2" fill="currentColor" />
          <path d="M24 13h10m24 0h10m-51 13h14" opacity=".7" />
        </>
      ) : kind === 'overlay_polaroid_note' ? (
        <g transform="rotate(5 44 20)">
          <path d="M23 7h42v26H23z" fill="currentColor" fillOpacity=".12" />
          <path d="M37 4h14v6H37z" fill="currentColor" fillOpacity=".4" />
          <path d="M29 17h22m-22 5h29m-12 6h11" opacity=".7" />
        </g>
      ) : kind === 'overlay_chapter_card' ? (
        <>
          <path d="M35 7h5m3 0h6m-22 6h34" opacity=".65" />
          <path d="M27 20h12m-6 0v7m12 0 4-8 4 8m-6.5-3h5" strokeWidth="2" />
          <path d="M34 32h20" opacity=".55" />
        </>
      ) : kind === 'principle_token_stream' ? (
        <>
          <rect x="7" y="10" width="15" height="18" rx="3" fill="currentColor" fillOpacity=".16" />
          <path d="M22 19h8M27 16l3 3-3 3" />
          <rect x="31" y="11" width="14" height="16" rx="2.5" />
          <path d="M35 19l2 2 4-4" strokeWidth="1.6" />
          <path d="M45 19h5" />
          <rect x="51" y="11" width="14" height="16" rx="2.5" opacity=".65" />
          <path d="M55 16l6 6M61 16l-6 6" strokeWidth="1.4" />
          <path d="M65 19h5" opacity=".5" />
          <rect
            x="70"
            y="11"
            width="12"
            height="16"
            rx="2.5"
            fill="currentColor"
            fillOpacity=".2"
          />
        </>
      ) : kind === 'principle_formula_stage' ? (
        <>
          <rect x="11" y="5" width="66" height="15" rx="3" fill="currentColor" fillOpacity=".12" />
          <path d="M19 15l5-6M19 9l5 6M27 10h3M36 11h8M36 14h8M50 15l4-7 4 7M51.5 13h5M63 10h4" />
          <path d="M26 20v6M62 20v6" opacity=".7" />
          <rect x="14" y="26" width="24" height="7" rx="2" opacity=".75" />
          <rect x="50" y="26" width="24" height="7" rx="2" opacity=".75" />
        </>
      ) : kind === 'principle_matrix_grid' ? (
        <>
          <rect x="15" y="7" width="8" height="8" rx="1.5" fill="currentColor" fillOpacity=".38" />
          <rect x="25" y="7" width="8" height="8" rx="1.5" opacity=".45" />
          <path d="M27 13l4-4" opacity=".6" />
          <rect x="35" y="7" width="8" height="8" rx="1.5" opacity=".45" />
          <path d="M37 13l4-4" opacity=".6" />
          <rect x="15" y="17" width="8" height="8" rx="1.5" fill="currentColor" fillOpacity=".38" />
          <rect x="25" y="17" width="8" height="8" rx="1.5" fill="currentColor" fillOpacity=".38" />
          <rect x="35" y="17" width="8" height="8" rx="1.5" opacity=".45" />
          <path d="M37 23l4-4" opacity=".6" />
          <rect x="15" y="27" width="8" height="6" rx="1.5" fill="currentColor" fillOpacity=".24" />
          <rect x="25" y="27" width="8" height="6" rx="1.5" fill="currentColor" fillOpacity=".24" />
          <rect x="35" y="27" width="8" height="6" rx="1.5" fill="currentColor" fillOpacity=".24" />
          <rect x="13.5" y="15.5" width="21" height="11" rx="2" strokeWidth="1.9" />
          <path d="M49 7v26" opacity=".4" />
          <rect x="54" y="8" width="21" height="11" rx="2" fill="currentColor" fillOpacity=".14" />
          <path d="M58 13.5h13M54 25h17M54 30h12" opacity=".75" />
        </>
      ) : kind === 'principle_distribution_compare' ? (
        <>
          <rect x="11" y="8" width="19" height="8" rx="1.8" fill="currentColor" fillOpacity=".4" />
          <rect x="30" y="8" width="16" height="8" rx="1.8" fill="currentColor" fillOpacity=".16" />
          <rect x="11" y="21" width="11" height="8" rx="1.8" fill="currentColor" fillOpacity=".4" />
          <rect
            x="22"
            y="21"
            width="24"
            height="8"
            rx="1.8"
            fill="currentColor"
            fillOpacity=".16"
          />
          <path d="M52 7v24" opacity=".4" />
          <path d="M64 7v24" opacity=".7" />
          <rect x="56" y="10" width="8" height="6" rx="1.2" opacity=".55" />
          <rect x="64" y="21" width="14" height="6" rx="1.2" fill="currentColor" fillOpacity=".4" />
        </>
      ) : kind === 'principle_param_sweep' ? (
        <>
          <path d="M15 7v23h58" opacity=".65" />
          <path d="M20 26C30 14 44 10 56 12s11 5 15 7" strokeWidth="1.9" />
          <path d="M20 27C32 22 46 18 71 21" strokeDasharray="3 2" opacity=".7" />
          <path d="M47 8v22" strokeDasharray="2 2" opacity=".6" />
          <circle cx="47" cy="11.5" r="2.6" fill="currentColor" />
        </>
      ) : kind === 'principle_timeline_bars' ? (
        <>
          <path d="M13 31h62" opacity=".55" />
          <rect x="15" y="7" width="18" height="6" rx="1.5" fill="currentColor" fillOpacity=".24" />
          <rect x="35" y="7" width="18" height="6" rx="1.5" fill="currentColor" fillOpacity=".24" />
          <rect x="55" y="7" width="18" height="6" rx="1.5" fill="currentColor" fillOpacity=".24" />
          <rect x="15" y="18" width="11" height="7" rx="1.5" opacity=".75" />
          <rect
            x="28"
            y="18"
            width="23"
            height="7"
            rx="1.5"
            fill="currentColor"
            fillOpacity=".32"
          />
          <path d="M51 5v26" strokeDasharray="2 2" opacity=".7" />
        </>
      ) : (
        <>
          <path
            d="M14 8h60M14 19h60M14 30h60M22 3v32M34 3v32M46 3v32M58 3v32M70 3v32"
            opacity=".22"
          />
          <ellipse cx="44" cy="19" rx="25" ry="9" transform="rotate(-17 44 19)" />
          <circle cx="44" cy="19" r="4" fill="currentColor" fillOpacity=".3" />
          <circle cx="66" cy="10" r="3" fill="currentColor" />
        </>
      )}
    </svg>
  );
}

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

/** 三块并排色样依次表示暗部、中间调和高光，随工作台的明暗主题取色。 */
function gradeSwatches(shadow: string, midtone: string, highlight: string) {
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

const EFFECT_PREVIEWS: Record<EffectPresetKind, React.ReactNode> = {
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

const TRANSITION_PREVIEWS: Record<keyof typeof TRANSITIONS, React.ReactNode> = {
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
};

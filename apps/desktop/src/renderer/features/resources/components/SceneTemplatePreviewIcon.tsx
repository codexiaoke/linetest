import type { ReactNode } from 'react';
import type { SceneTemplateId } from '@linetest/contracts';

const DEFAULT_STAGE_PREVIEW: ReactNode = (
  <>
    <path d="M14 8h60M14 19h60M14 30h60M22 3v32M34 3v32M46 3v32M58 3v32M70 3v32" opacity=".22" />
    <ellipse cx="44" cy="19" rx="25" ry="9" transform="rotate(-17 44 19)" />
    <circle cx="44" cy="19" r="4" fill="currentColor" fillOpacity=".3" />
    <circle cx="66" cy="10" r="3" fill="currentColor" />
  </>
);

const SCENE_TEMPLATE_PREVIEWS: Partial<Record<SceneTemplateId, ReactNode>> = {
  three_hero_stage: (
    <>
      <ellipse cx="44" cy="26" rx="31" ry="6" opacity=".4" />
      <path d="m44 4 13 7v13l-13 8-13-8V11z" fill="currentColor" fillOpacity=".15" />
      <path d="m31 11 13 8 13-8m-13 8v13" />
      <path d="M17 24c-8 6 22 13 51 4" strokeWidth="2.3" />
    </>
  ),
  canvas_corkboard_stage: (
    <>
      <rect x="14" y="6" width="60" height="24" rx="3" opacity=".35" />
      <path d="M44 14v17M34 31h20" />
      <path d="M25 18l38-5" strokeWidth="1.9" />
      <path d="M21 25h8M59 20h8" strokeWidth="1.8" />
    </>
  ),
  canvas_wish_pond_stage: (
    <>
      <path d="M20 9a5 5 0 1 0 6 6 4 4 0 1 1-6-6Z" fill="currentColor" fillOpacity=".4" />
      <ellipse cx="42" cy="27" rx="18" ry="5" fill="currentColor" fillOpacity=".18" />
      <ellipse cx="42" cy="27" rx="10" ry="2.4" opacity=".6" />
      <rect x="61" y="10" width="15" height="20" rx="2" opacity=".65" />
      <path d="M64 15h9M64 20h9M64 25h9" opacity=".5" />
    </>
  ),
  canvas_chapter_title: (
    <>
      <circle cx="44" cy="11" r="4.5" fill="currentColor" fillOpacity=".2" />
      <path d="M24 22h40" strokeWidth="2.4" />
      <path d="M32 28h24" opacity=".6" />
    </>
  ),
  canvas_metric_hero: (
    <>
      <rect x="13" y="8" width="27" height="22" rx="3" opacity=".45" />
      <rect x="48" y="8" width="27" height="22" rx="3" fill="currentColor" fillOpacity=".14" />
      <path d="M18 24h17" opacity=".55" strokeWidth="2" />
      <path d="M53 24h10" strokeWidth="2.4" />
      <path d="M18 16h12M53 16h15" />
    </>
  ),
  canvas_flow_pipeline: (
    <>
      <rect x="10" y="13" width="14" height="12" rx="2.5" />
      <rect x="37" y="13" width="14" height="12" rx="2.5" fill="currentColor" fillOpacity=".16" />
      <rect x="64" y="13" width="14" height="12" rx="2.5" />
      <path d="M24 19h13M51 19h13" />
      <circle cx="30.5" cy="19" r="1.8" fill="currentColor" />
      <circle cx="57.5" cy="19" r="1.8" fill="currentColor" />
    </>
  ),
  overlay_keyword_pop: (
    <>
      <path d="M8 30h70" opacity=".3" />
      <rect x="39" y="5" width="38" height="18" rx="4" fill="currentColor" fillOpacity=".12" />
      <path d="M45 10v9m5-6h20m-20 5h12" />
      <path d="m33 12-4-2m6 9-5 2" opacity=".65" />
    </>
  ),
  overlay_talking_callout: (
    <>
      <circle cx="28" cy="13" r="5" opacity=".6" />
      <path d="M16 30c0-13 24-13 24 0" opacity=".6" />
      <rect x="47" y="5" width="28" height="27" rx="4" fill="currentColor" fillOpacity=".12" />
      <path d="M52 11h17m-17 7h2m4 0h10m-16 7h2m4 0h8" />
    </>
  ),
  overlay_vlog_title: (
    <>
      <path d="M9 13V5h13m44 0h13v8M9 25v8h13m44 0h13v-8" opacity=".45" />
      <path d="M38 9h12m-21 6h13m-6.5 0v9m8-1 4.5-9 4.5 9m-7-3h5" />
      <path d="M34 28h20" opacity=".65" />
    </>
  ),
  overlay_location_stamp: (
    <>
      <path d="M17 7v24" strokeWidth="2.4" />
      <circle cx="25" cy="11" r="1.2" fill="currentColor" />
      <path d="M30 11h12m-18 9h37m-37 6h21" />
    </>
  ),
  overlay_letterbox_caption: (
    <>
      <rect x="8" y="4" width="72" height="30" rx="2" opacity=".5" />
      <path d="M9 5h70v4H9zM9 28h70v5H9z" fill="currentColor" fillOpacity=".32" />
      <path d="m18 24 10-8 6 5 7-6 12 9" opacity=".6" />
      <path d="M35 30.5h18m14 0h5" />
    </>
  ),
  overlay_camera_rec: (
    <>
      <path d="M9 14V6h12m46 0h12v8M9 24v8h12m46 0h12v-8" />
      <circle cx="18" cy="13" r="2" fill="currentColor" />
      <path d="M24 13h10m24 0h10m-51 13h14" opacity=".7" />
    </>
  ),
  overlay_polaroid_note: (
    <g transform="rotate(5 44 20)">
      <path d="M23 7h42v26H23z" fill="currentColor" fillOpacity=".12" />
      <path d="M37 4h14v6H37z" fill="currentColor" fillOpacity=".4" />
      <path d="M29 17h22m-22 5h29m-12 6h11" opacity=".7" />
    </g>
  ),
  overlay_chapter_card: (
    <>
      <path d="M35 7h5m3 0h6m-22 6h34" opacity=".65" />
      <path d="M27 20h12m-6 0v7m12 0 4-8 4 8m-6.5-3h5" strokeWidth="2" />
      <path d="M34 32h20" opacity=".55" />
    </>
  ),
  principle_token_stream: (
    <>
      <rect x="7" y="10" width="15" height="18" rx="3" fill="currentColor" fillOpacity=".16" />
      <path d="M22 19h8M27 16l3 3-3 3" />
      <rect x="31" y="11" width="14" height="16" rx="2.5" />
      <path d="M35 19l2 2 4-4" strokeWidth="1.6" />
      <path d="M45 19h5" />
      <rect x="51" y="11" width="14" height="16" rx="2.5" opacity=".65" />
      <path d="M55 16l6 6M61 16l-6 6" strokeWidth="1.4" />
      <path d="M65 19h5" opacity=".5" />
      <rect x="70" y="11" width="12" height="16" rx="2.5" fill="currentColor" fillOpacity=".2" />
    </>
  ),
  principle_formula_stage: (
    <>
      <rect x="11" y="5" width="66" height="15" rx="3" fill="currentColor" fillOpacity=".12" />
      <path d="M19 15l5-6M19 9l5 6M27 10h3M36 11h8M36 14h8M50 15l4-7 4 7M51.5 13h5M63 10h4" />
      <path d="M26 20v6M62 20v6" opacity=".7" />
      <rect x="14" y="26" width="24" height="7" rx="2" opacity=".75" />
      <rect x="50" y="26" width="24" height="7" rx="2" opacity=".75" />
    </>
  ),
  principle_matrix_grid: (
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
  ),
  principle_distribution_compare: (
    <>
      <rect x="11" y="8" width="19" height="8" rx="1.8" fill="currentColor" fillOpacity=".4" />
      <rect x="30" y="8" width="16" height="8" rx="1.8" fill="currentColor" fillOpacity=".16" />
      <rect x="11" y="21" width="11" height="8" rx="1.8" fill="currentColor" fillOpacity=".4" />
      <rect x="22" y="21" width="24" height="8" rx="1.8" fill="currentColor" fillOpacity=".16" />
      <path d="M52 7v24" opacity=".4" />
      <path d="M64 7v24" opacity=".7" />
      <rect x="56" y="10" width="8" height="6" rx="1.2" opacity=".55" />
      <rect x="64" y="21" width="14" height="6" rx="1.2" fill="currentColor" fillOpacity=".4" />
    </>
  ),
  principle_param_sweep: (
    <>
      <path d="M15 7v23h58" opacity=".65" />
      <path d="M20 26C30 14 44 10 56 12s11 5 15 7" strokeWidth="1.9" />
      <path d="M20 27C32 22 46 18 71 21" strokeDasharray="3 2" opacity=".7" />
      <path d="M47 8v22" strokeDasharray="2 2" opacity=".6" />
      <circle cx="47" cy="11.5" r="2.6" fill="currentColor" />
    </>
  ),
  principle_timeline_bars: (
    <>
      <path d="M13 31h62" opacity=".55" />
      <rect x="15" y="7" width="18" height="6" rx="1.5" fill="currentColor" fillOpacity=".24" />
      <rect x="35" y="7" width="18" height="6" rx="1.5" fill="currentColor" fillOpacity=".24" />
      <rect x="55" y="7" width="18" height="6" rx="1.5" fill="currentColor" fillOpacity=".24" />
      <rect x="15" y="18" width="11" height="7" rx="1.5" opacity=".75" />
      <rect x="28" y="18" width="23" height="7" rx="1.5" fill="currentColor" fillOpacity=".32" />
      <path d="M51 5v26" strokeDasharray="2 2" opacity=".7" />
    </>
  ),
};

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
      {SCENE_TEMPLATE_PREVIEWS[kind] ?? DEFAULT_STAGE_PREVIEW}
    </svg>
  );
}

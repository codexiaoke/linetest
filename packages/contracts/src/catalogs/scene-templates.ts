import { TICKS_PER_SECOND } from '../shared/time.js';
import type { SceneTemplateId } from '../templates/director-packs.js';
import type { SceneTemplateCategory } from '../templates/principle-templates.js';

/** 内置 3D / Canvas 2D 场景模板元数据目录，供左侧元素库分组展示与主进程生成代码复用。 */
export const SCENE_TEMPLATE_CATALOG = [
  {
    id: 'three_hero_stage',
    category: 'stage',
    label: '3D 泛光舞台',
    description: 'Three.js PBR 金属几何体 + 能量光环 + 粒子星河 + UnrealBloom 泛光',
    runtime: 'three',
    durationTicks: 300_000,
  },
  {
    id: 'canvas_blueprint_orbit',
    category: 'stage',
    label: '蓝图粒子动效',
    description: 'Canvas 2D 工程制图网格 + 3D 线框投影 + 坐标 HUD 与动态标题',
    runtime: 'canvas2d',
    durationTicks: 240_000,
  },
  {
    id: 'canvas_corkboard_stage',
    category: 'stage',
    label: '软木板天平舞台',
    description: 'Canvas 2D 暖木射灯软木板 + 物理阻尼木质天平跷跷板，适合取舍对比与故事叙事',
    runtime: 'canvas2d',
    durationTicks: 240_000,
  },
  {
    id: 'canvas_wish_pond_stage',
    category: 'stage',
    label: '星夜许愿池舞台',
    description: 'Canvas 2D 2.5D 星月夜空 + 暖光路灯 + 喷泉许愿池与图标陈列架，适合开场引入',
    runtime: 'canvas2d',
    durationTicks: 240_000,
  },
  {
    id: 'canvas_chapter_title',
    category: 'stage',
    label: '动效章节片头',
    description: 'Canvas 2D 矢量图标徽章 + 弹性标题展开 + 底部字幕净空，适合开场钩子与章节转折',
    runtime: 'canvas2d',
    durationTicks: 180_000,
  },
  {
    id: 'canvas_metric_hero',
    category: 'stage',
    label: '核心数据反差卡',
    description: 'Canvas 2D 前后指标并排反差对比 + 进度条与涨幅胶囊，横竖屏自适应',
    runtime: 'canvas2d',
    durationTicks: 240_000,
  },
  {
    id: 'canvas_flow_pipeline',
    category: 'stage',
    label: '四步链路流光图',
    description: 'Canvas 2D 四节点矢量图标卡片 + 动态光脉冲连线，适合架构与流程拆解',
    runtime: 'canvas2d',
    durationTicks: 240_000,
  },
  {
    id: 'principle_token_stream',
    category: 'principle',
    label: 'Token 序列流水线',
    description:
      '参数化逐词生成与并行验收动画：前文输入、因果箭头、单步计时、通过/拒绝/补采着色与汇总',
    runtime: 'canvas2d',
    durationTicks: 360_000,
  },
  {
    id: 'principle_formula_stage',
    category: 'principle',
    label: '公式推演舞台',
    description:
      '参数化大字号公式舞台：支持上下标渲染、逐项点亮、引线注释与最终结论高亮，横竖屏自适应',
    runtime: 'canvas2d',
    durationTicks: 300_000,
  },
  {
    id: 'principle_matrix_grid',
    category: 'principle',
    label: '矩阵与掩码网格',
    description:
      '参数化正方格矩阵与掩码演示：支持因果掩码、分区框选着色、按行/列/对角/分区逐步点亮与图例',
    runtime: 'canvas2d',
    durationTicks: 360_000,
  },
  {
    id: 'principle_distribution_compare',
    category: 'principle',
    label: '分布对比与残差',
    description:
      '参数化概率分布对比与残差归一化：支持并排柱状/堆叠比例条、高亮注释与 max(0, a−b) 归一化动画',
    runtime: 'canvas2d',
    durationTicks: 360_000,
  },
  {
    id: 'principle_param_sweep',
    category: 'principle',
    label: '参数扫描曲线',
    description:
      '参数化多曲线扫描与最优点标注：按路径长度平滑描线、实时游标大字读数、区间带与横竖屏自适应',
    runtime: 'canvas2d',
    durationTicks: 360_000,
  },
  {
    id: 'principle_timeline_bars',
    category: 'principle',
    label: '时间线与甘特对比',
    description:
      '参数化多泳道执行时序与上下同比例尺对比：自动算总时长与加速比、防溢出段标、时间游标与横竖屏适配',
    runtime: 'canvas2d',
    durationTicks: 360_000,
  },
  {
    id: 'overlay_keyword_pop',
    category: 'overlay',
    label: '关键词跳字弹卡',
    description: '在实拍画面边缘弹出关键词、徽章和简短标注',
    runtime: 'canvas2d',
    durationTicks: 150_000,
  },
  {
    id: 'overlay_talking_callout',
    category: 'overlay',
    label: '口播侧边要点卡',
    description: '在人物身侧随口播节奏逐条展示要点',
    runtime: 'canvas2d',
    durationTicks: 300_000,
  },
  {
    id: 'overlay_vlog_title',
    category: 'overlay',
    label: 'Vlog 电影片名',
    description: '在实拍片头叠加电影片名、副标与章节信息',
    runtime: 'canvas2d',
    durationTicks: 4 * TICKS_PER_SECOND,
  },
  {
    id: 'overlay_location_stamp',
    category: 'overlay',
    label: '旅行地点邮戳',
    description: '用细竖线标出拍摄地点、时间和沿途注记',
    runtime: 'canvas2d',
    durationTicks: 3.5 * TICKS_PER_SECOND,
  },
  {
    id: 'overlay_letterbox_caption',
    category: 'overlay',
    label: '宽银幕电影黑边',
    description: '沿画面上下边缘升起黑边，可在下沿标注胶片、短句和日期',
    runtime: 'canvas2d',
    durationTicks: 5 * TICKS_PER_SECOND,
  },
  {
    id: 'overlay_camera_rec',
    category: 'overlay',
    label: '复古电影机取景框',
    description: '叠加取景角标、录制时间码和曝光参数',
    runtime: 'canvas2d',
    durationTicks: 4 * TICKS_PER_SECOND,
  },
  {
    id: 'overlay_polaroid_note',
    category: 'overlay',
    label: '拍立得手帐便签',
    description: '在画面留白处贴上旅行手记和日期',
    runtime: 'canvas2d',
    durationTicks: 3.5 * TICKS_PER_SECOND,
  },
  {
    id: 'overlay_chapter_card',
    category: 'overlay',
    label: '电影章节转场卡',
    description: '用章节号、细金线和片名标出旅程转场',
    runtime: 'canvas2d',
    durationTicks: 3 * TICKS_PER_SECOND,
  },
] as const satisfies readonly {
  readonly id: SceneTemplateId;
  readonly category: SceneTemplateCategory;
  readonly label: string;
  readonly description: string;
  readonly runtime: 'three' | 'canvas2d';
  readonly durationTicks: number;
}[];

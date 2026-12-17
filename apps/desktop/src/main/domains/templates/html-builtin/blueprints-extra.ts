import type {
  BlueprintBeat,
  BuiltinHtmlTemplateId,
  BuiltinStyleKitId,
  DirectorBlueprint,
  SceneTemplateId,
} from '@linetest/contracts';

type Component = BuiltinHtmlTemplateId | SceneTemplateId;
export type BlueprintBeatSpec = [BlueprintBeat['role'], string, number, Component, string];
export type BlueprintRecipeSpec = Pick<
  DirectorBlueprint,
  'id' | 'name' | 'genre' | 'directorNotes' | 'examplePrompt'
> & {
  style: BuiltinStyleKitId;
  tags: string[];
  beats: BlueprintBeatSpec[];
  portrait?: boolean;
};

const headline = 'html_kinetic_headline';
const bento = 'html_bento_showcase';
const note = 'html_talking_editorial_card';
const lowerThird = 'html_talking_lower_third';
const app = 'html_app_walkthrough_frame';
const chain = 'html_principle_architecture';
const outro = 'html_outro_cta_card';

/** 后 6 套内置成片配方定义（演示、硬核原理、胶片 Vlog、DV 跟拍、新闻专刊与系列专栏）。 */
export const EXTRA_BLUEPRINT_RECIPES: readonly BlueprintRecipeSpec[] = [
  {
    id: 'bp_app_walkthrough',
    name: '拟真 App 操作演示',
    genre: 'product_demo',
    style: 'style_warm_editorial',
    portrait: true,
    tags: ['教程', '手机演示', '实机'],
    beats: [
      ['hook', '一句话痛点引入', 3, headline, '点明用户最常踩的操作困扰。'],
      [
        'demo',
        '拟真界面分步操作',
        6,
        app,
        '按真实菜单还原选项，支持 enable/disable/tap 与触控涟漪。',
      ],
      [
        'demo',
        '实机录屏套手机框',
        6,
        'overlay_phone_mockup',
        '把真机录屏装进钛金属灵动岛手机样机验证结果。',
      ],
      ['outro', '自查清单收尾', 4, outro, '用 2–3 条可复核动作帮观众确认设置成功。'],
    ],
    directorNotes: '按实机设备选择 phone 或 desktop 外壳，状态文案用中性动作结果，不硬塞无关标签。',
    examplePrompt: '做一条竖屏手机设置教程，先演示开启离线缓存开关，再套手机样机展示断网打开效果。',
  },
  {
    id: 'bp_principle_deep_dive',
    name: '硬核原理图解拆解',
    genre: 'explainer',
    style: 'style_engineering_blueprint',
    tags: ['原理', '动画', '数据证据'],
    beats: [
      ['hook', '从现象发问', 3, headline, '用直观现象与反常识问题抓住前 3 秒。'],
      ['point', '全局架构脉络', 6, chain, '先建立 4–6 步宏观链路，让观众知道局部所处位置。'],
      [
        'demo',
        '微观机制演进',
        7,
        'principle_token_stream',
        '逐拍展示数据流、流水线或 Token 吞吐机制。',
      ],
      [
        'proof',
        '分布证据对比',
        7,
        'principle_distribution_compare',
        '用同尺度分布与残差验证原理解释的收益。',
      ],
      ['point', '核心公式直觉', 6, 'principle_formula_stage', '逐项点亮公式中每个变量与物理意义。'],
      ['outro', '回归直觉总结', 4, outro, '用三句人话收束整期原理。'],
    ],
    directorNotes: '每幕只讲清一个因果环节；长解说按旁白真实时长对齐动画节拍，结尾呼应开场问题。',
    examplePrompt:
      '用硬核科普风格解释投机解码为什么更快，先画全链路，再展示 Token 验证流水线与分布对比。',
  },
  {
    id: 'bp_vlog_film_diary',
    name: '温暖胶片旅行日记',
    genre: 'vlog',
    style: 'style_warm_film',
    tags: ['旅拍', '胶片', '氛围'],
    beats: [
      [
        'intro',
        '开篇衬线片名',
        5,
        'overlay_vlog_title',
        '在建立远景上浮现章节号与暖白衬线标题，保留环境原声。',
      ],
      [
        'point',
        '地点坐标印记',
        4,
        'overlay_location_stamp',
        '切入街景或海岸时在角落轻轻印出地点与时间。',
      ],
      [
        'demo',
        '拍立得随笔手记',
        5,
        'overlay_polaroid_note',
        '在静物或人物特写角落贴出带胶带的手写感便签。',
      ],
      [
        'outro',
        '电影宽银幕收束',
        5,
        'overlay_letterbox_caption',
        '最后空镜压出上下黑边与一句余韵字幕，底乐缓出。',
      ],
    ],
    directorNotes:
      '优先用实拍空镜与踩点剪辑托底，叠层点到为止不挡人脸与地平线，转场用 fade 与 light_leak。',
    examplePrompt:
      '把海岛一天素材剪成温暖胶片 Vlog，开头打章节片名，中段加地点印章和拍立得手记，结尾宽银幕收尾。',
  },
  {
    id: 'bp_vlog_retro_dv',
    name: '复古 DV 现场记录',
    genre: 'vlog',
    style: 'style_warm_film',
    portrait: true,
    tags: ['手持', '现场感', '取景框'],
    beats: [
      [
        'hook',
        '开机录制取景框',
        4,
        'overlay_camera_rec',
        '开启 REC 闪烁红点、时间码与 showBattery 电量标，保留现场声。',
      ],
      [
        'point',
        '转场切换地点',
        4,
        'overlay_location_stamp',
        '进入新场景时配合环境声提前亮出地点坐标。',
      ],
      [
        'demo',
        '双视角跟拍分屏',
        5,
        'overlay_split_screen',
        '把环境全景与细节特写用分屏同框呈现现场层次。',
      ],
      ['outro', '收机落版标题', 4, 'overlay_vlog_title', '动作结束前打出精炼收尾标题与日期。'],
    ],
    directorNotes: '保留手持脚步声和对话原声，取景框自动避让底部字幕区，时间码按镜头自然推进。',
    examplePrompt: '把夜市跟拍剪成竖屏复古 DV 记录，开场带 REC 电量取景框，中段双机位分屏。',
  },
  {
    id: 'bp_editorial_quote_essay',
    name: '新闻深读与观点专刊',
    genre: 'news',
    style: 'style_warm_editorial',
    tags: ['快讯', '引语', '矩阵证据'],
    beats: [
      ['intro', '频道直播角标', 4, 'overlay_news_bug', '建立资讯权威感，可选开启确定性呼吸红点。'],
      [
        'hook',
        '核心原话引语卡',
        5,
        'overlay_quote_card',
        '在受访者或资料画面上精准呈现可追溯原话与出处。',
      ],
      ['point', '编辑要点拆解', 6, note, '逐层拆解事件背景、争议焦点与关键时间线。'],
      [
        'proof',
        '结构化证据矩阵',
        7,
        'principle_matrix_grid',
        '用行列矩阵直观对比多方方案或关键维度。',
      ],
      ['outro', '底部滚动快讯条', 5, 'overlay_news_ticker', '汇总延伸动态与后续看点，平稳收束。'],
    ],
    directorNotes: '引语与事实严格区分，出处不明时不加引号；新闻角标与滚动条均避开主字幕区。',
    examplePrompt:
      '把这组行业财报与访谈素材做成深度快讯，开头带频道角标与引语卡，中段用矩阵对比三家策略。',
  },
  {
    id: 'bp_series_brand_episode',
    name: '系列专栏与趋势复盘',
    genre: 'general',
    style: 'style_deep_space',
    tags: ['专栏', '趋势曲线', '品牌片头'],
    beats: [
      [
        'intro',
        '3D 专栏片头识别',
        3,
        'three_hero_stage',
        '固定几何形态与品牌强调色，建立跨集统一识别。',
      ],
      ['hook', '栏目主讲名牌', 4, lowerThird, '固定主讲人姓名、栏目名与期号标签。'],
      [
        'point',
        '参数趋势扫掠图',
        7,
        'principle_param_sweep',
        '用多曲线平滑演进与峰值高亮展示关键拐点。',
      ],
      ['demo', '本期看点模块拼贴', 5, bento, '一屏总结核心数据与落地案例。'],
      ['outro', '下期预告落版', 4, outro, '复用栏目眉题预告下一期主题并给出关注入口。'],
    ],
    directorNotes: '跨集保持同一套风格包、底乐基调与片头时长，只需替换期号、数据曲线与下期预告。',
    examplePrompt:
      '为我的每周 AI 专栏做第 08 期模板：3D 片头接主讲名牌，中段展示模型成本曲线，结尾预告下期。',
  },
];

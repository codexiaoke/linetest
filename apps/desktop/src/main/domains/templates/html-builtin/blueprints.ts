import { DirectorBlueprintSchema, type DirectorBlueprint } from '@linetest/contracts';
import { EXTRA_BLUEPRINT_RECIPES, type BlueprintRecipeSpec } from './blueprints-extra.js';

// 推荐顺序按首次出场去重，确保导演拿到的组件清单覆盖全部活跃画件且不含历史退役项。
function recipe({ style, beats, portrait, ...info }: BlueprintRecipeSpec): DirectorBlueprint {
  return DirectorBlueprintSchema.parse({
    ...info,
    source: 'builtin',
    license: 'MIT',
    version: '1.0.0',
    tagline: info.tags.join(' · '),
    description: beats.map((b) => b[1]).join(' → '),
    defaultAspectRatio: portrait ? '9:16' : '16:9',
    supportedAspectRatios: ['16:9', '9:16'],
    defaultStyleKitId: style,
    recommendedComponentIds: [...new Set(beats.map((b) => b[3]))],
    beats: beats.map(([role, label, targetSeconds, componentId, note]) => ({
      role,
      label,
      targetSeconds,
      componentId,
      note,
    })),
  });
}

const headline = 'html_kinetic_headline';
const bento = 'html_bento_showcase';
const note = 'html_talking_editorial_card';
const punch = 'html_talking_punch_banner';
const hud = 'html_talking_tech_hud';
const lowerThird = 'html_talking_lower_third';
const stat = 'html_keynote_stat_hero';
const chain = 'html_principle_architecture';
const quote = 'html_quote_spotlight';
const outro = 'html_outro_cta_card';

const CORE_RECIPES: readonly BlueprintRecipeSpec[] = [
  {
    id: 'bp_kinetic_typography',
    name: '动感节奏大字报',
    genre: 'kinetic',
    style: 'style_neon_pulse',
    portrait: true,
    tags: ['竖屏', '节奏', '纠偏'],
    beats: [
      ['hook', '划掉误区抛观点', 3, headline, '用 strikeLine 红线划掉常见误解，重音落在最后一行。'],
      [
        'point',
        '关键词重音弹出',
        3,
        'overlay_keyword_pop',
        '配合实拍或底板在重音拍打出精炼关键词。',
      ],
      ['proof', '原话定格佐证', 4, quote, '摘出核心金句并用高亮下划线扫完再切。'],
      ['outro', '行动落版', 3, outro, '收拢两条可执行结论，给出明确下一步。'],
    ],
    directorNotes:
      '重拍交给字，弱拍留空；切镜交替使用 zoom_through 与 whip_pan，末帧留半秒呼吸口。',
    examplePrompt: '做一条 15 秒竖屏快节奏观点短片，先划掉“越长越专业”的误区，再给三条实操建议。',
  },
  {
    id: 'bp_bento_product_grid',
    name: 'Bento 模块产品评测',
    genre: 'product_demo',
    style: 'style_swiss_minimal',
    tags: ['产品', '规格', '评测'],
    beats: [
      ['hook', '亮出核心规格', 4, bento, '主格放最抓人的指标，侧格放 2–3 项真实使用条件。'],
      ['demo', '细节部位标注', 5, 'overlay_part_callout', '在产品特写画面用引线点出关键硬件部件。'],
      ['proof', '实测前后反差', 5, stat, '保持前后同单位对比，用聚光拉开数据差距。'],
      ['outro', '售价与权益落版', 4, 'overlay_price_tag', '在收尾镜头给出清晰价格与原价划线对比。'],
    ],
    directorNotes: '一屏最多四个信息点，实测数据须同口径标注；无实拍时保留多格卡片与参数反差。',
    examplePrompt:
      '用我给的录音机参数和特写镜头，先讲 36 小时续航，再标出麦克风阵列并对比竞品售价。',
  },
  {
    id: 'bp_talking_editorial',
    name: '精致杂志风口播',
    genre: 'talking_head',
    style: 'style_warm_editorial',
    tags: ['口播', '名牌', '画中画'],
    beats: [
      ['intro', '主讲人出场名牌', 4, lowerThird, '在原声开口前 3 秒于人物下角滑出姓名与头衔。'],
      ['point', '侧边磨砂提要卡', 6, note, '随口播逻辑逐条展开 3 个要点，自动避开人脸。'],
      ['proof', '满屏金句切出', 4, quote, '保留口播原声作为 L-cut，画面短暂切出金句强化记忆。'],
      [
        'demo',
        '圆形画中画演示',
        6,
        'overlay_picture_in_picture',
        '主屏切入资料或案例，用 shape="circle" 把主讲人缩到角落。',
      ],
      ['outro', '要点收尾卡', 4, outro, '总结本期三条洞见并引导关注。'],
    ],
    directorNotes:
      '先精剪口播气口与口癖再叠包装；换边构图时重新避让人物，底乐维持 -14 dB 与 -9 dB 闪避。',
    examplePrompt:
      '把这段访谈口播剪成杂志质感，开头加主讲名牌，中段配要点卡，讲到案例时用圆形画中画切过去。',
  },
  {
    id: 'bp_talking_short_punch',
    name: '9:16 爆款竖屏口播',
    genre: 'talking_head',
    style: 'style_neon_pulse',
    portrait: true,
    tags: ['竖屏口播', '额头横幅', '胸口卡'],
    beats: [
      ['hook', '额头强钩子横幅', 3, punch, '把反常识提问压到 8 字内打在额头上方安全区。'],
      ['point', '红线纠偏切出卡', 3, headline, '切满屏大字报，用 strikeLine 划掉旧做法再亮正解。'],
      [
        'demo',
        '胸口悬浮要点卡',
        5,
        note,
        '使用 placement="bottom_card" 悬在胸口与字幕之间，不挡脸。',
      ],
      [
        'proof',
        '非对称对比分屏',
        5,
        'overlay_split_screen',
        '用 splitRatio=0.62 突出改前/改后实拍画面反差。',
      ],
    ],
    directorNotes: '竖屏全程避让顶部刘海、右侧互动区与底部双行字幕；重音词配合短促微音效与推镜。',
    examplePrompt:
      '把这段竖屏口播剪成 20 秒高完播短视频，开头用额头横幅抛出误区，胸口卡片总结三步法。',
  },
  {
    id: 'bp_talking_tech_hud',
    name: '极客技术解析口播',
    genre: 'talking_head',
    style: 'style_deep_space',
    tags: ['技术口播', 'HUD', '实测'],
    beats: [
      ['intro', '主讲身份标识', 4, lowerThird, '在技术演示开场标出讲者角色与项目名称。'],
      ['hook', '技术指标侧栏', 5, hud, '在人物旁或胸口卡位列出延迟、吞吐与占比条。'],
      ['point', '多步架构拆解', 7, chain, '按请求经过顺序逐层点亮 3–6 个模块，可叠加圆形画中画。'],
      [
        'proof',
        '耗时甘特对比',
        7,
        'principle_timeline_bars',
        '用真实流水线耗时对比优化前后的端到端加速比。',
      ],
      ['outro', '复测结论数据卡', 4, stat, '同口径亮出最终收益与口径说明。'],
    ],
    directorNotes:
      '所有指标取自用户实测或日志，缺测项不臆造；代码或架构屏出现时主讲人可切圆形画中画。',
    examplePrompt:
      '结合我的口播和性能日志，先打延迟 HUD，再拆解 4 层架构，最后用耗时条对比优化前后。',
  },
  {
    id: 'bp_keynote_launch',
    name: 'Keynote 极简产品发布',
    genre: 'product_demo',
    style: 'style_swiss_minimal',
    tags: ['发布会', '3D开场', '数据反差'],
    beats: [
      [
        'intro',
        '3D 几何主视觉开场',
        4,
        'three_hero_stage',
        '以极简旋转几何体与星尘建立发布会仪式感。',
      ],
      ['proof', '重磅数字揭晓', 5, stat, '原值先出现，留半拍再以滚动大字揭晓新突破。'],
      [
        'demo',
        '桌面端实机展示',
        6,
        'overlay_laptop_mockup',
        '将产品录屏装入钛金属笔记本样机中展示真实界面。',
      ],
      ['point', '核心特性拼贴', 5, bento, '主格突出核心亮点，侧格补齐兼容与功耗细节。'],
      ['outro', '发布收尾行动', 4, outro, '给出明确的试用或升级指引。'],
    ],
    directorNotes:
      '数字揭晓前短暂压低底乐，留足 1 秒读数时间；转场以 whip_pan 与 blur_dissolve 交替。',
    examplePrompt: '用两版导出耗时和桌面录屏做一条极简产品发布短片，3D 开场后亮出 4 倍提速数据。',
  },
];

/** 12 套覆盖全品类的成片配方：全部使用活跃 33 套画件，零历史退役项，双画幅可直接展开。 */
export const BUILTIN_DIRECTOR_BLUEPRINTS: readonly DirectorBlueprint[] = Object.freeze(
  [...CORE_RECIPES, ...EXTRA_BLUEPRINT_RECIPES].map(recipe),
);

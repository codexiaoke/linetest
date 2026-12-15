import {
  DirectorBlueprintSchema,
  type DirectorBlueprint,
  type BlueprintBeat,
  type BuiltinHtmlTemplateId,
  type BuiltinStyleKitId,
  type SceneTemplateId,
} from '@linetest/contracts';

type Component = BuiltinHtmlTemplateId | SceneTemplateId;
type Beat = [BlueprintBeat['role'], string, number, Component, string];
type Recipe = Pick<
  DirectorBlueprint,
  'id' | 'name' | 'genre' | 'directorNotes' | 'examplePrompt'
> & {
  style: BuiltinStyleKitId;
  tags: string[];
  beats: Beat[];
  portrait?: boolean;
};

// 推荐顺序按首次出场去重，确保导演拿到的组件清单能覆盖每个节拍。
function recipe({ style, beats, portrait, ...info }: Recipe): DirectorBlueprint {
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
const stat = 'html_keynote_stat_hero';
const app = 'html_app_walkthrough_frame';
const chain = 'html_principle_architecture';
const film = 'html_vlog_film_diary';
const dv = 'html_vlog_dv_finder';
const quote = 'html_quote_spotlight';
const outro = 'html_outro_cta_card';

/** 配方提供可编辑的叙事节拍与素材条件，不在枚举目录时生成片段或修改作品。 */
export const BUILTIN_DIRECTOR_BLUEPRINTS: readonly DirectorBlueprint[] = Object.freeze([
  recipe({
    id: 'bp_kinetic_typography',
    name: 'Kinetic Typography 动感节奏大字报',
    genre: 'kinetic',
    style: 'style_neon_pulse',
    tags: ['节奏', '短句'],
    beats: [
      ['hook', '抢第一拍', 2, headline, '用两行短句提问，把动词留到第二拍。'],
      ['point', '逐字加速', 3, headline, '按语意逐行落字，第三行起缩短停顿。'],
      ['proof', '停在重音', 3, quote, '保留原话，把答案下划线扫完再切。'],
      ['outro', '落版', 2, headline, '复用开场句式，只换最后一个词。'],
    ],
    directorNotes: '重拍交给字，弱拍留空。最后半秒让画面静止，给循环播放留一个呼吸口。',
    examplePrompt: '把“再等一秒，光就来了”做成十秒的摄影节奏片，最后落在“光”上。',
  }),
  recipe({
    id: 'bp_bento_product_grid',
    name: 'Bento Grid 现代模块拼贴',
    genre: 'product_demo',
    style: 'style_swiss_minimal',
    tags: ['产品', '规格'],
    beats: [
      ['hook', '亮出主卖点', 4, bento, '大格给用户最在意的指标，小格放使用条件。'],
      ['demo', '放大细节', 5, 'overlay_part_callout', '在产品特写上标出影响该指标的部件。'],
      ['proof', '并列对照', 5, stat, '注明两次测试使用的环境和单位。'],
      ['outro', '回到全貌', 4, bento, '固定主格，换成使用场景和购买前须知。'],
    ],
    directorNotes: '一屏最多四个信息点。缺少实拍时保留格子，用已核实的规格说明细节。',
    examplePrompt: '用我给的录音机规格和特写，先讲续航，再讲存储和重量。',
  }),
  recipe({
    id: 'bp_talking_editorial',
    name: '精致杂志风口播',
    genre: 'talking_head',
    style: 'style_warm_editorial',
    tags: ['人物', '边注'],
    beats: [
      ['hook', '原声设问', 4, note, '等人物说完第一个短句，再在留白侧给问题。'],
      ['point', '拆解观点', 7, note, '每说完一层才出现一条边注，保留另一侧视线。'],
      ['proof', '摘出原话', 5, quote, '只摘取可追溯的原句，保留人物声音。'],
      ['outro', '回到人物', 4, note, '用一句追问收尾，末尾撤掉卡片。'],
    ],
    directorNotes: '以讲话者呼吸分段。构图换边时重新检查人脸位置，卡片随空白侧移动。',
    examplePrompt: '把这段采访剪成一页会动的杂志，提炼两条关于城市散步的观察。',
  }),
  recipe({
    id: 'bp_talking_short_punch',
    name: '高能短视频动感大字',
    genre: 'talking_head',
    style: 'style_neon_pulse',
    portrait: true,
    tags: ['竖屏', '重音'],
    beats: [
      ['hook', '抓住误区', 2, punch, '把口播反问压到八个字内，放在额头上方。'],
      ['point', '揭开答案', 3, headline, '切满屏短句，最后一行才给答案。'],
      ['demo', '原片示范', 4, punch, '回到操作素材，只在动作开始时打一次提示。'],
      ['outro', '带走口诀', 2, punch, '原声说完口诀，横幅随后退场。'],
    ],
    directorNotes: '跟随语气落点切镜。每句只强调一个词，保留竖屏底部双行字幕空间。',
    examplePrompt: '剪成一条竖屏口播，开头问为什么手机拍夜景总是糊，跟着我的示范给答案。',
  }),
  recipe({
    id: 'bp_talking_tech_hud',
    name: '极客技术解析口播',
    genre: 'talking_head',
    style: 'style_deep_space',
    tags: ['实测', '技术口播'],
    beats: [
      ['hook', '亮出异常', 4, hud, '在人物空白侧列出异常值及其单位。'],
      ['point', '追踪路径', 6, chain, '让旁白跟着脉冲逐层定位瓶颈。'],
      ['demo', '复现实验', 6, hud, '切回原始录屏，侧栏保留相同指标顺序。'],
      ['proof', '复测收尾', 5, stat, '对齐采样窗口，展示处理前后差异。'],
    ],
    directorNotes: '监测值取自素材或用户给出的日志，缺测项不补数。避开代码和人脸。',
    examplePrompt: '根据我的延迟日志和讲解录像，剪一段定位音频卡顿的技术口播。',
  }),
  recipe({
    id: 'bp_keynote_launch',
    name: 'Keynote 极简产品发布',
    genre: 'product_demo',
    style: 'style_swiss_minimal',
    tags: ['发布', '对比'],
    beats: [
      ['intro', '提出等待成本', 3, headline, '先呈现一次用户等待的场景。'],
      ['proof', '揭晓新数字', 5, stat, '原值先出现，留一拍再给新值和变化幅度。'],
      ['demo', '展开体验', 6, bento, '主格保留核心收益，其余格子写适用场景。'],
      ['outro', '给出试用路径', 4, outro, '只留一个明确的试用动作。'],
    ],
    directorNotes: '前后数字使用同一单位，注明测试范围。数字揭晓时降低配乐，留足读数时间。',
    examplePrompt: '用两版导出耗时实测做极简发布短片，片尾邀请观众试用新版本。',
  }),
  recipe({
    id: 'bp_app_walkthrough',
    name: '拟真 App 避坑演示',
    genre: 'product_demo',
    style: 'style_warm_editorial',
    tags: ['教程', '设置'],
    beats: [
      ['hook', '指出误操作', 3, headline, '一句话说明用户会碰到的麻烦。'],
      ['demo', '找到入口', 6, app, '照截图还原菜单顺序，光标点中目标开关。'],
      ['demo', '检查结果', 6, app, '切到下一层设置，按点击后的状态解释变化。'],
      ['outro', '列出自查项', 4, outro, '用两个可观察的结果帮助观众复核。'],
    ],
    directorNotes: '先核实版本与菜单名称。每屏只演示一次真实可用的操作，提示音跟随点击表。',
    examplePrompt: '按两张设置截图演示出门前如何离线保存笔记，最后提醒我断网复查。',
  }),
  recipe({
    id: 'bp_principle_deep_dive',
    name: '硬核原理图解拆解',
    genre: 'explainer',
    style: 'style_engineering_blueprint',
    tags: ['链路', '原理'],
    beats: [
      ['hook', '从现象发问', 3, headline, '用一个可观察到的现象开场。'],
      ['point', '建立全链路', 7, chain, '用三个或四个节点连接输入和输出。'],
      ['demo', '深入关键一步', 7, chain, '展开最难的节点，用同一个例子走完子步骤。'],
      ['proof', '回看现象', 5, quote, '把输入和输出的关系写成完整结论。'],
    ],
    directorNotes: '每次讲解只推进一段连线。首次出现术语时用旁白说明含义，结尾回答开场问题。',
    examplePrompt: '从一张照片为什么能压缩讲起，把量化这一步单独展开。',
  }),
  recipe({
    id: 'bp_vlog_film_diary',
    name: '温暖胶片旅行日记',
    genre: 'vlog',
    style: 'style_warm_film',
    tags: ['旅行', '手记'],
    beats: [
      ['intro', '抵达', 5, film, '用远景交代地点，保留到站的原声。'],
      ['point', '路上小事', 6, 'overlay_polaroid_note', '挑一张近景，手记只记一个感官细节。'],
      ['transition', '等光线变化', 5, film, '同一地点换一个时段，轻叠化串起两段。'],
      ['outro', '回望', 5, film, '最后一个空镜留给风声，提前淡出文字。'],
    ],
    directorNotes: '以实际行程决定顺序。日期地点从素材核对，角标给人物和地平线让位。',
    examplePrompt: '把渔港一天剪成三则胶片手记，最后让海浪声多留两秒。',
  }),
  recipe({
    id: 'bp_vlog_retro_dv',
    name: '复古 DV 现场记录',
    genre: 'vlog',
    style: 'style_warm_film',
    tags: ['手持', '现场声'],
    beats: [
      ['hook', '开机瞬间', 3, dv, '从人物动作中间切入，让录制灯先亮。'],
      ['point', '跟拍', 6, dv, '保留脚步和轻微晃动，四角读数避开主体。'],
      ['transition', '换地点', 3, 'overlay_location_stamp', '用环境声提前带出下一处地点。'],
      ['outro', '收机', 4, dv, '留住告别的原话，在动作结束时硬切。'],
    ],
    directorNotes: '时间码按镜头重新计时。取景读数属于复古装饰，真实设备参数需另核实。',
    examplePrompt: '把夜市跟拍剪成家用录像机的感觉，保留摊主招呼和收摊声。',
  }),
  recipe({
    id: 'bp_editorial_quote_essay',
    name: '金句观点深读专刊',
    genre: 'news',
    style: 'style_warm_editorial',
    tags: ['引文', '深读'],
    beats: [
      ['hook', '引出原话', 6, quote, '保留上下文所需的限定词和署名。'],
      ['intro', '补足背景', 5, note, '配合采访或资料画面列出时间、地点和人物。'],
      ['proof', '核对论据', 6, bento, '把能追溯的事实分格摆放，注明来源。'],
      ['outro', '重读原句', 6, quote, '换一个关键词强调，留出默读时间。'],
    ],
    directorNotes: '引文与解读分镜呈现。没有可信出处时去掉引号，改用作者自己的陈述。',
    examplePrompt: '用我提供的访谈和资料做一篇城市更新短评，开头和结尾读同一句话。',
  }),
  recipe({
    id: 'bp_series_brand_episode',
    name: '系列专栏与品牌片头',
    genre: 'general',
    style: 'style_deep_space',
    tags: ['专栏', '片头'],
    beats: [
      ['intro', '栏目识别', 3, headline, '固定栏目名、期号位置和落字节拍。'],
      ['hook', '本期问题', 4, quote, '提出本期悬念，署名区显示主讲人。'],
      ['point', '内容预告', 5, bento, '主格展示主题，侧格预告两个具体问题。'],
      ['outro', '约定下一期', 4, outro, '复用栏目眉题，预告下一期并给出关注入口。'],
    ],
    directorNotes: '跨集保持片头声音和强调色一致，替换期号、选题与下期预告即可。',
    examplePrompt: '为我的每周摄影专栏做第三期片头和片尾，本期讲侧光，下期讲逆光。',
  }),
]);

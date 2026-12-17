import {
  overlayPlacements,
  type SceneTemplateId,
  type TemplatePropField,
  type TemplatePropSubField,
} from '@linetest/contracts';

const str = (
  key: string,
  label: string,
  required: boolean,
  description?: string,
): TemplatePropField => ({
  key,
  label,
  type: 'string',
  required,
  ...(description ? { description } : {}),
});

const num = (
  key: string,
  label: string,
  required: boolean,
  bounds?: readonly [number?, number?],
): TemplatePropField => ({
  key,
  label,
  type: 'number',
  required,
  ...(bounds?.[0] !== undefined ? { min: bounds[0] } : {}),
  ...(bounds?.[1] !== undefined ? { max: bounds[1] } : {}),
});

const bool = (key: string, label: string, description?: string): TemplatePropField => ({
  key,
  label,
  type: 'boolean',
  required: false,
  ...(description ? { description } : {}),
});

const color = (key: string, label: string): TemplatePropField => ({
  key,
  label,
  type: 'color',
  required: false,
});

const choose = (
  key: string,
  label: string,
  options: readonly string[],
  required = false,
): TemplatePropField => ({
  key,
  label,
  type: 'enum',
  required,
  options: [...options],
});

const objList = (
  key: string,
  label: string,
  itemFields: readonly TemplatePropSubField[],
  spec: { min: number; max: number; required?: boolean },
): TemplatePropField => ({
  key,
  label,
  type: 'object_list',
  required: spec.required ?? true,
  min: spec.min,
  max: spec.max,
  itemFields: [...itemFields],
});

const placementField = (id: Parameters<typeof overlayPlacements>[0]): TemplatePropField[] => {
  const options = overlayPlacements(id);
  return options.length ? [choose('placement', '位置', options)] : [];
};

const accent = color('accentColor', '强调色');

const LEGACY_FIELDS: Record<SceneTemplateId, readonly TemplatePropField[]> = {
  three_hero_stage: [
    str('eyebrow', '眉标', false, '可选英文或短标签'),
    str('title', '主标题', false, '居中展示的大标题'),
    str('subtitle', '副标题', false, '主标题下方的短说明'),
    choose('geometry', '几何形态', ['torus', 'icosahedron', 'octahedron']),
    accent,
  ],
  canvas_blueprint_orbit: [str('title', '主标题', false), str('subtitle', '副标题', false)],
  canvas_corkboard_stage: [
    str('title', '主标题', false),
    str('leftLabel', '左侧标签', false),
    str('rightLabel', '右侧标签', false),
    num('tilt', '倾角', false, [-1, 1]),
  ],
  canvas_wish_pond_stage: [
    str('badge', '角标', false),
    str('title', '主标题', false),
    str('subtitle', '副标题', false),
  ],
  canvas_chapter_title: [
    str('eyebrow', '眉标', false),
    str('title', '主标题', false),
    str('subtitle', '副标题', false),
    str('icon', '图标', false),
  ],
  canvas_metric_hero: [
    str('title', '主标题', false),
    str('beforeLabel', '对比前标签', false),
    str('beforeValue', '对比前数值', false),
    str('afterLabel', '对比后标签', false),
    str('afterValue', '对比后数值', false),
    str('deltaBadge', '变化徽章', false),
  ],
  canvas_flow_pipeline: [
    str('title', '主标题', false),
    objList(
      'nodes',
      '节点列表',
      [
        { key: 'label', label: '节点名', type: 'string', required: true },
        { key: 'icon', label: '图标', type: 'string', required: false },
      ],
      { min: 2, max: 4, required: false },
    ),
  ],
  principle_token_stream: [
    str('title', '标题', true),
    str('producer', '生成方标签', true),
    objList(
      'tokens',
      '序列词元',
      [
        { key: 'text', label: '词元文本', type: 'string', required: true },
        {
          key: 'state',
          label: '状态',
          type: 'enum',
          required: true,
          options: ['pending', 'accepted', 'rejected', 'resampled'],
        },
      ],
      { min: 1, max: 12 },
    ),
    str('summary', '汇总结论', false),
  ],
  principle_formula_stage: [
    str('title', '标题', true),
    str('lhs', '等式左侧', false),
    objList(
      'terms',
      '公式分项',
      [
        { key: 'text', label: '公式片段', type: 'string', required: true },
        { key: 'note', label: '引线注释', type: 'string', required: false },
        { key: 'tone', label: '强调语义', type: 'string', required: false },
      ],
      { min: 1, max: 8 },
    ),
    str('result', '最终结论', false),
  ],
  principle_matrix_grid: [
    str('title', '标题', true),
    str('revealMode', '揭示方式', false, 'row / col / diagonal / region'),
    str('summary', '结论说明', false),
  ],
  principle_distribution_compare: [
    str('title', '标题', true),
    { key: 'categories', label: '分类轴', type: 'string_list', required: true, min: 2, max: 12 },
    choose('mode', '展示模式', ['bars', 'stacked']),
    str('summary', '结论说明', false),
  ],
  principle_param_sweep: [str('title', '标题', true), str('summary', '结论说明', false)],
  principle_timeline_bars: [
    str('title', '标题', true),
    choose('revealBy', '揭示粒度', ['lane', 'segment']),
    str('summary', '对比结论', false),
  ],
  overlay_keyword_pop: [
    str('keyword', '关键词', true),
    str('kicker', '眉标', false),
    str('subtitle', '副说明', false),
    str('badge', '编号徽章', false),
    ...placementField('overlay_keyword_pop'),
    accent,
  ],
  overlay_talking_callout: [
    str('title', '标题', true),
    objList(
      'points',
      '要点列表',
      [
        { key: 'label', label: '要点', type: 'string', required: true },
        { key: 'detail', label: '补充说明', type: 'string', required: false },
        { key: 'highlight', label: '高亮', type: 'boolean', required: false },
      ],
      { min: 1, max: 4 },
    ),
    choose('revealMode', '入场模式', ['stagger', 'all', 'beats']),
    ...placementField('overlay_talking_callout'),
    accent,
  ],
  overlay_vlog_title: [
    str('chapter', '章节号', false),
    str('title', '片名', true),
    str('subtitle', '副标题', false),
    str('meta', '日期地点信息', false),
    ...placementField('overlay_vlog_title'),
    accent,
  ],
  overlay_location_stamp: [
    str('location', '地点', true),
    str('timeLabel', '时间', false),
    str('caption', '短注', false),
    ...placementField('overlay_location_stamp'),
    accent,
  ],
  overlay_letterbox_caption: [
    str('caption', '底栏短句', false),
    str('dateStamp', '日期印记', false),
    str('filmStock', '胶片型号', false),
    num('barHeightRatio', '黑边高度比', false, [0.06, 0.14]),
    num('barOpacity', '黑边不透明度', false, [0.55, 1]),
    accent,
  ],
  overlay_camera_rec: [
    str('cameraLabel', '机位标签', false),
    str('meta', '曝光参数', false),
    num('timecodeOffsetSec', '时间码偏移秒', false, [0]),
    bool('showCrosshair', '显示中心准星'),
    bool('showBattery', '显示电量指示'),
    accent,
  ],
  overlay_polaroid_note: [
    str('title', '标题', true),
    str('note', '手记短句', false),
    str('date', '日期', false),
    num('tiltDegrees', '倾角', false, [-6, 6]),
    ...placementField('overlay_polaroid_note'),
    accent,
  ],
  overlay_chapter_card: [
    str('chapter', '章节号', true),
    str('title', '章节标题', true),
    str('subtitle', '副标题', false),
    ...placementField('overlay_chapter_card'),
    accent,
  ],
  overlay_news_bug: [
    str('title', '栏目名', true),
    bool('live', '直播标志'),
    str('timeLabel', '时间文案', false),
    ...placementField('overlay_news_bug'),
    accent,
  ],
  overlay_news_ticker: [
    str('label', '栏头标签', false),
    { key: 'items', label: '快讯条目', type: 'string_list', required: true, min: 1, max: 6 },
    num('speed', '滚动速度', false, [1, 1080]),
    accent,
  ],
  overlay_quote_card: [
    str('quote', '引文正文', true),
    str('author', '说话人', true),
    str('source', '出处', false),
    ...placementField('overlay_quote_card'),
    accent,
  ],
  overlay_part_callout: [
    num('x', '锚点横坐标', true, [0, 1]),
    num('y', '锚点纵坐标', true, [0, 1]),
    str('title', '部件名称', true),
    str('detail', '部件说明', false),
    accent,
  ],
  overlay_spec_card: [
    str('title', '标题', true),
    objList(
      'rows',
      '参数行',
      [
        { key: 'name', label: '参数名', type: 'string', required: true },
        { key: 'value', label: '数值', type: 'number', required: true },
        { key: 'unit', label: '单位', type: 'string', required: false },
      ],
      { min: 2, max: 4 },
    ),
    bool('countUp', '数字滚动递增'),
    ...placementField('overlay_spec_card'),
    accent,
  ],
  overlay_price_tag: [
    num('price', '现价', true, [0]),
    str('currency', '货币符号', false),
    num('originalPrice', '划线原价', false, [0]),
    str('promo', '促销标签', false),
    ...placementField('overlay_price_tag'),
    accent,
  ],
  overlay_phone_mockup: [bool('rounded', '圆角边框'), bool('notch', '灵动岛/顶部传感器')],
  overlay_laptop_mockup: [],
  overlay_split_screen: [
    choose('direction', '分屏方向', ['horizontal', 'vertical']),
    num('splitRatio', '首槽占比', false, [0.3, 0.7]),
    str('firstLabel', '首槽标签', false),
    str('secondLabel', '次槽标签', false),
    bool('divider', '显示分割线'),
  ],
  overlay_picture_in_picture: [
    choose('placement', '小窗角落', ['top_left', 'top_right', 'bottom_left', 'bottom_right']),
    choose('shape', '小窗形态', ['rounded', 'circle', 'portrait_card']),
  ],
};

/** 返回旧 Canvas/Three 模板的结构化参数字段清单，供 inspect_template 与导演填参使用。 */
export function legacyTemplatePropsFields(id: SceneTemplateId): readonly TemplatePropField[] {
  return LEGACY_FIELDS[id];
}

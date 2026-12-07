import { Button, Dialog, FieldLabel, Select, TextArea, TextField } from '../../shared/ui';
import { PrimitiveObjectSchema } from '@linetest/contracts';

import { command, type ClipView, type Send } from '../../shared/model';
import { primitives as s } from '../../shared/styles';
type Obj = Extract<
  ClipView['takes'][number]['payload'],
  { kind: 'primitive_scene' }
>['objects'][number];
const chartTypes = [
  { value: 'bar', label: '柱状图' },
  { value: 'line', label: '折线图' },
  { value: 'scatter', label: '散点图' },
  { value: 'waffle', label: '点阵图' },
];
const layouts = [
  { value: 'counter', label: '计数器' },
  { value: 'kpi_row', label: '指标行' },
  { value: 'timeline', label: '时间轴' },
];
const frameStyles = [
  { value: 'circle', label: '圆形' },
  { value: 'rounded', label: '圆角' },
  { value: 'browser_window', label: '浏览器窗口' },
  { value: 'device_card', label: '设备卡片' },
];
const mascotMoods = [
  { value: 'happy', label: '微笑眨眼' },
  { value: 'thinking', label: '托腮思考' },
  { value: 'confused', label: '疑问问号' },
  { value: 'sweat', label: '冒汗无奈' },
  { value: 'idea', label: '灵光灯泡' },
  { value: 'pray', label: '双手合十' },
  { value: 'confident', label: '自信挑眉' },
  { value: 'surprised', label: '惊讶张嘴' },
];
const mascotStyles = [
  { value: 'monocle', label: '单边眼镜学者' },
  { value: 'classic', label: '经典圆脸贴纸' },
  { value: 'minimal', label: '极简线稿贴纸' },
];
const kanbanLayouts = [
  { value: 'story_card', label: '故事卡片（彩色标签行）' },
  { value: 'columns', label: '多栏看板（如 P0/P1/P2）' },
];

function fields(obj: Obj) {
  function text(name: string, label: string, value = '', multiline = false) {
    const Field = multiline ? TextArea : TextField;
    return (
      <FieldLabel key={name}>
        {label}
        <Field name={name} defaultValue={value} />
      </FieldLabel>
    );
  }
  function select(name: string, label: string, value: string, options: typeof chartTypes) {
    return (
      <FieldLabel key={name}>
        {label}
        <Select name={name} aria-label={label} defaultValue={value} options={options} />
      </FieldLabel>
    );
  }
  switch (obj.kind) {
    case 'code_stepper':
      return obj.steps.map((step, i) => text(String(i), '步骤 ' + (i + 1), step, true));
    case 'terminal_box':
      return text('lines', '终端内容', obj.lines.join('\n'), true);
    case 'callout_card':
      return [text('title', '标题', obj.title, true), text('body', '正文', obj.body, true)];
    case 'math_formula':
      return text('latex', 'LaTeX 公式', obj.latex, true);
    case 'matrix_grid':
      return text('cells', '矩阵单元格（JSON 二维数组）', JSON.stringify(obj.cells), true);
    case 'queue_track':
      return obj.items.map((o) => text(o.id, o.id, o.label, true));
    case 'diagram_graph':
      return obj.nodes.map((o) => text(o.id, o.id, o.label, true));
    case 'data_chart':
      return [
        select('chartType', '图表类型', obj.chartType, chartTypes),
        text('title', '图表标题', obj.title),
        text('unit', '单位', obj.unit),
        text('items', '数据项（JSON）', JSON.stringify(obj.items), true),
      ];
    case 'quote_card':
      return [
        text('source', '来源', obj.source),
        text('author', '作者', obj.author),
        text('badge', '徽章', obj.badge),
        text('quote', '引用正文', obj.quote, true),
        text('highlights', '高亮关键词（逗号分隔）', obj.highlights.join(', ')),
      ];
    case 'compare_table':
      return [
        text('title', '表格标题', obj.title),
        text('highlightColumn', '高亮列号（从 0 开始，可留空）', obj.highlightColumn?.toString()),
        text('columns', '列头（JSON）', JSON.stringify(obj.columns), true),
        text('rows', '行数据（JSON）', JSON.stringify(obj.rows), true),
      ];
    case 'metric_hud':
      return [
        select('layout', '布局', obj.layout, layouts),
        text('title', 'HUD 标题', obj.title),
        text('metrics', '指标列表（JSON）', JSON.stringify(obj.metrics), true),
      ];
    case 'pip_frame':
      return [
        select('style', '外观样式', obj.style, frameStyles),
        text('title', '窗口标题', obj.title),
        text('subtitle', '副标题', obj.subtitle),
        text('speaker', '主讲人', obj.speaker),
        text('badge', '徽章', obj.badge),
      ];
    case 'mascot_badge':
      return [
        select('mood', '表情情绪', obj.mood, mascotMoods),
        select('style', '贴纸造型', obj.style, mascotStyles),
        text('name', '底部名牌', obj.name),
        text('speech', '顶部气泡台词', obj.speech),
        text('accentColor', '角色强调色（#RRGGBB，可留空）', obj.accentColor),
      ];
    case 'kanban_board':
      return [
        select('layout', '看板布局', obj.layout, kanbanLayouts),
        text('title', '看板标题', obj.title),
        text('badge', '徽章', obj.badge),
        text('columns', '分栏与卡片（JSON）', JSON.stringify(obj.columns), true),
      ];
  }
}

function editedFields(obj: Obj, form: FormData) {
  const read = (name: string) => String(form.get(name) ?? '');
  const optional = (name: string) => read(name).trim() || undefined;
  function json(name: string, label: string): unknown {
    try {
      return JSON.parse(read(name));
    } catch {
      throw Error(label + '需要有效的 JSON');
    }
  }
  switch (obj.kind) {
    case 'code_stepper':
      return { steps: obj.steps.map((_, i) => read(String(i))) };
    case 'terminal_box':
      return { lines: read('lines').split('\n') };
    case 'callout_card':
      return { title: read('title'), body: read('body') };
    case 'math_formula':
      return { latex: read('latex') };
    case 'matrix_grid':
      return { cells: json('cells', '矩阵单元格') };
    case 'queue_track':
      return { items: obj.items.map((item) => ({ ...item, label: read(item.id) })) };
    case 'diagram_graph':
      return { nodes: obj.nodes.map((node) => ({ ...node, label: read(node.id) })) };
    case 'data_chart':
      return {
        title: read('title'),
        chartType: read('chartType'),
        unit: optional('unit'),
        items: json('items', '数据项'),
      };
    case 'quote_card':
      return {
        source: read('source'),
        author: optional('author'),
        badge: optional('badge'),
        quote: read('quote'),
        highlights: read('highlights')
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean),
      };
    case 'compare_table': {
      const column = optional('highlightColumn');
      if (column && !/^\d+$/.test(column)) throw Error('高亮列号须为非负整数，或留空');
      return {
        title: optional('title'),
        highlightColumn: column === undefined ? undefined : Number(column),
        columns: json('columns', '列头'),
        rows: json('rows', '行数据'),
      };
    }
    case 'metric_hud':
      return { layout: read('layout'), title: read('title'), metrics: json('metrics', '指标列表') };
    case 'pip_frame':
      return {
        style: read('style'),
        title: optional('title'),
        subtitle: optional('subtitle'),
        speaker: optional('speaker'),
        badge: optional('badge'),
      };
    case 'mascot_badge':
      return {
        mood: read('mood'),
        style: read('style'),
        name: optional('name'),
        speech: optional('speech'),
        accentColor: optional('accentColor'),
      };
    case 'kanban_board':
      return {
        layout: read('layout'),
        title: read('title'),
        badge: optional('badge'),
        columns: json('columns', '分栏与卡片'),
      };
  }
}

/** 仅回写双击的语义对象，保留同一片段内其他原语、动作及候选。 */
export function PrimitiveQuickEditor({
  obj,
  clip,
  send,
  close,
  report,
}: {
  obj: Obj;
  clip: ClipView;
  send: Send;
  close: () => void;
  report: (e: unknown) => void;
}) {
  return (
    <Dialog title="编辑原语" close={close}>
      <form
        className={s.form}
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            const object = PrimitiveObjectSchema.parse({
              ...obj,
              ...editedFields(obj, new FormData(e.currentTarget)),
            });
            if (
              await send(
                command({
                  type: 'update_primitive',
                  clipId: clip.id,
                  takeId: clip.activeTakeId,
                  object,
                }),
              )
            )
              close();
          } catch (err) {
            report(err);
          }
        }}
      >
        {fields(obj)}
        <Button type="submit" variant="primary">
          保存修改
        </Button>
      </form>
    </Dialog>
  );
}

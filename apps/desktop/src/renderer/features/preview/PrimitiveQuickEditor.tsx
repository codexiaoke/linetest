import { Button, Dialog, FieldLabel, TextArea } from '../../shared/ui';
import { PrimitiveObjectSchema, type PrimitiveObject } from '@linetest/contracts';

import { command, type ClipView, type Send } from '../../shared/model';
import { primitives as s } from '../../shared/styles';
type Obj = Extract<
  ClipView['takes'][number]['payload'],
  { kind: 'primitive_scene' }
>['objects'][number];
function fields(obj: Obj): [string, string][] {
  switch (obj.kind) {
    case 'code_stepper':
      return obj.steps.map((step, i) => ['步骤 ' + (i + 1), step]);
    case 'terminal_box':
      return [['终端内容', obj.lines.join('\n')]];
    case 'callout_card':
      return [
        ['标题', obj.title],
        ['正文', obj.body],
      ];
    case 'math_formula':
      return [['LaTeX 公式', obj.latex]];
    case 'matrix_grid':
      return [['矩阵单元格（JSON 二维数组）', JSON.stringify(obj.cells)]];
    case 'queue_track':
      return obj.items.map((o) => [o.id, o.label]);
    case 'diagram_graph':
      return obj.nodes.map((o) => [o.id, o.label]);
    case 'data_chart':
      return [
        ['图表标题', obj.title],
        ['数据项（JSON）', JSON.stringify(obj.items)],
      ];
    case 'quote_card':
      return [
        ['来源', obj.source],
        ['引用正文', obj.quote],
        ['高亮关键词（逗号分隔）', obj.highlights.join(', ')],
      ];
    case 'compare_table':
      return [
        ['表格标题', obj.title ?? ''],
        ['列头（JSON）', JSON.stringify(obj.columns)],
        ['行数据（JSON）', JSON.stringify(obj.rows)],
      ];
    case 'metric_hud':
      return [
        ['HUD 标题', obj.title],
        ['指标列表（JSON）', JSON.stringify(obj.metrics)],
      ];
    case 'pip_frame':
      return [
        ['窗口标题', obj.title ?? ''],
        ['副标题', obj.subtitle ?? ''],
        ['主讲人', obj.speaker ?? ''],
      ];
  }
}
function changed(obj: Obj, values: string[]): PrimitiveObject {
  const parsed = PrimitiveObjectSchema.parse(obj);
  switch (parsed.kind) {
    case 'code_stepper':
      parsed.steps = values;
      break;
    case 'terminal_box':
      parsed.lines = (values[0] ?? '').split('\n');
      break;
    case 'callout_card':
      [parsed.title, parsed.body] = [values[0] ?? '', values[1] ?? ''];
      break;
    case 'math_formula':
      parsed.latex = values[0] ?? '';
      break;
    case 'matrix_grid':
      return PrimitiveObjectSchema.parse({ ...parsed, cells: JSON.parse(values[0] ?? '') });
    case 'queue_track':
      parsed.items.forEach((item, i) => {
        item.label = values[i] ?? item.label;
      });
      break;
    case 'diagram_graph':
      parsed.nodes.forEach((node, i) => {
        node.label = values[i] ?? node.label;
      });
      break;
    case 'data_chart':
      return PrimitiveObjectSchema.parse({
        ...parsed,
        title: values[0] ?? parsed.title,
        items: JSON.parse(values[1] ?? '[]'),
      });
    case 'quote_card':
      return PrimitiveObjectSchema.parse({
        ...parsed,
        source: values[0] ?? parsed.source,
        quote: values[1] ?? parsed.quote,
        highlights: (values[2] ?? '')
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean),
      });
    case 'compare_table':
      return PrimitiveObjectSchema.parse({
        ...parsed,
        title: values[0]?.trim() || undefined,
        columns: JSON.parse(values[1] ?? '[]'),
        rows: JSON.parse(values[2] ?? '[]'),
      });
    case 'metric_hud':
      return PrimitiveObjectSchema.parse({
        ...parsed,
        title: values[0] ?? parsed.title,
        metrics: JSON.parse(values[1] ?? '[]'),
      });
    case 'pip_frame':
      return PrimitiveObjectSchema.parse({
        ...parsed,
        title: values[0]?.trim() || undefined,
        subtitle: values[1]?.trim() || undefined,
        speaker: values[2]?.trim() || undefined,
      });
  }
  return parsed;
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
          const values = new FormData(e.currentTarget).getAll('value').map(String);
          try {
            if (
              await send(
                command({
                  type: 'update_primitive',
                  clipId: clip.id,
                  takeId: clip.activeTakeId,
                  object: changed(obj, values),
                }),
              )
            )
              close();
          } catch (err) {
            report(err);
          }
        }}
      >
        {fields(obj).map(([label, value], i) => (
          <FieldLabel key={i}>
            {label}
            <TextArea name="value" defaultValue={value} />
          </FieldLabel>
        ))}
        <Button type="submit" variant="primary">
          保存文字
        </Button>
      </form>
    </Dialog>
  );
}

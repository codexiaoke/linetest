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

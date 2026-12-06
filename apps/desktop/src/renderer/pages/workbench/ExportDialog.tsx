import { Button, Dialog, FieldLabel, Select, TextField } from '../../shared/ui';
import { FPS_PRESETS } from '@linetest/contracts';
import { type WorkView, type Send, viewport } from '../../shared/model';

import { primitives as s } from '../../shared/styles';
export function ExportDialog({
  view,
  send,
  done,
  close,
}: {
  view: WorkView;
  send: Send;
  done: () => void;
  close: () => void;
}) {
  const fps = [
    view.work.fps,
    ...FPS_PRESETS.filter(
      (f) => f.numerator !== view.work.fps.numerator || f.denominator !== view.work.fps.denominator,
    ),
  ];
  const v = viewport(view.work.aspectRatio);
  return (
    <Dialog title="导出 MP4" close={close}>
      <form
        className={s.form}
        onSubmit={async (e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget),
            scale = Number(data.get('scale'));
          const rate = fps[Number(data.get('fps'))] ?? view.work.fps,
            outputPath = String(data.get('output')).trim();
          if (
            await send({
              type: 'start_export',
              preset: {
                aspectRatio: v.aspectRatio,
                widthPx: v.widthPx * scale,
                heightPx: v.heightPx * scale,
                fps: rate,
                format: 'mp4',
              },
              ...(outputPath ? { outputPath } : {}),
            })
          )
            done();
        }}
      >
        <FieldLabel>
          分辨率
          <Select
            aria-label="分辨率"
            name="scale"
            defaultValue="1"
            options={[1, 2].map((k) => ({
              value: String(k),
              label: v.widthPx * k + ' × ' + v.heightPx * k,
            }))}
          />
        </FieldLabel>
        <FieldLabel>
          帧率
          <Select
            aria-label="帧率"
            name="fps"
            defaultValue="0"
            options={fps.map((f, i) => ({
              value: String(i),
              label: f.numerator + (f.denominator !== 1 ? '/' + f.denominator : '') + ' fps',
            }))}
          />
        </FieldLabel>
        <FieldLabel>
          输出路径（可选）
          <TextField name="output" placeholder="使用默认导出位置" />
        </FieldLabel>
        <Button type="submit" variant="primary">
          开始导出
        </Button>
      </form>
    </Dialog>
  );
}

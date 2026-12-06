import { FPS_PRESETS } from '@linetest/contracts';
import { type WorkView, type Send, viewport } from '../../shared/model/workbench-view';
import { Dialog } from '../../shared/ui';
import s from '../../shared/styles/primitives.module.css';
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
        <label>
          分辨率
          <select name="scale">
            {[1, 2].map((k) => (
              <option key={k} value={k}>
                {v.widthPx * k} × {v.heightPx * k}
              </option>
            ))}
          </select>
        </label>
        <label>
          帧率
          <select name="fps">
            {fps.map((f, i) => (
              <option key={i} value={i}>
                {f.numerator}
                {f.denominator !== 1 ? '/' + f.denominator : ''} fps
              </option>
            ))}
          </select>
        </label>
        <label>
          输出路径（可选）
          <input name="output" placeholder="使用默认导出位置" />
        </label>
        <button className={s.primary}>开始导出</button>
      </form>
    </Dialog>
  );
}

import type { PortraitReflowWarning } from '@linetest/contracts';
import type { WorkView } from '../../../shared/model';
import { Badge, Button, Disclosure } from '../../../shared/ui';
import s from '../PreviewMonitor.module.css';

const WARNING_LABELS: Record<PortraitReflowWarning['reason'], string> = {
  overflow: '内容超出画面',
  small_text: '文字过小',
  cropped_media: '素材被裁切',
  overlap: '前景元素遮挡',
  manual_check: '需要人工检查',
};

/** 竖屏复核清单使用宿主推送的片段 ID 和实际入帧。 */
export function PortraitControls({
  view,
  warnings,
  locate,
}: {
  view: WorkView;
  warnings: readonly PortraitReflowWarning[];
  locate: (clipId: string, frame: number) => void;
}) {
  if (!warnings.length) return null;
  return (
    <div className={s.portraitTools} role="group" aria-label="竖屏工具">
      <div className={s.portraitReview}>
        <Disclosure
          title={
            <>
              竖屏复核提醒 <Badge tone="warning">{warnings.length}</Badge>
            </>
          }
        >
          <ul className={s.portraitWarnings}>
            {warnings.map(({ clipId, elementId, reason, message }, index) => {
              const timing = view.timeline.clips.find((item) => item.clipId === clipId);
              return (
                <li key={JSON.stringify([clipId, elementId, reason, index])}>
                  <Button
                    size="xs"
                    disabled={!timing}
                    onClick={() => timing && locate(clipId, timing.startFrame)}
                  >
                    {clipId}
                  </Button>
                  <strong title={reason}>{WARNING_LABELS[reason]}</strong>
                  <div>{message}</div>
                </li>
              );
            })}
          </ul>
        </Disclosure>
      </div>
    </div>
  );
}

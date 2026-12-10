import { useState } from 'react';
import {
  TransformFitSchema,
  type PortraitReflowWarning,
  type Transform,
} from '@linetest/contracts';
import { Badge, Button, Disclosure, Select } from '../../shared/ui';
import type { Send, WorkView } from '../../shared/model';
import s from './PreviewMonitor.module.css';

const FIT_OPTIONS = [
  { value: 'blur_background', label: '模糊填边' },
  { value: 'contain', label: '完整适配' },
  { value: 'cover', label: '裁切填满' },
];

const WARNING_LABELS: Record<PortraitReflowWarning['reason'], string> = {
  overflow: '内容超出画面',
  small_text: '文字过小',
  cropped_media: '素材被裁切',
  overlap: '前景元素遮挡',
  manual_check: '需要人工检查',
};

/** 竖屏重排仅写入正式作品，复核清单使用宿主推送的片段 ID 和实际入帧。 */
export function PortraitControls({
  view,
  warnings,
  send,
  locate,
}: {
  view: WorkView;
  warnings: readonly PortraitReflowWarning[];
  send: Send;
  locate: (clipId: string, frame: number) => void;
}) {
  const [fit, setFit] = useState<Transform['fit']>('blur_background');
  const [pending, setPending] = useState(false);
  const canReflow = view.status === 'base' && view.work.aspectRatio === '9:16';
  if (!canReflow && !warnings.length) return null;

  return (
    <div className={s.portraitTools} role="group" aria-label="竖屏工具">
      {canReflow && (
        <>
          <Select
            aria-label="竖屏默认填充模式"
            options={FIT_OPTIONS}
            value={fit}
            disabled={pending}
            onChange={(value) => {
              const parsed = TransformFitSchema.safeParse(value);
              if (parsed.success) setFit(parsed.data);
            }}
          />
          <Button
            size="xs"
            disabled={pending}
            onClick={async () => {
              setPending(true);
              try {
                await send({ type: 'auto_reflow_portrait', defaultFit: fit });
              } finally {
                setPending(false);
              }
            }}
          >
            竖屏自动重排
          </Button>
        </>
      )}
      {warnings.length > 0 && (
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
      )}
    </div>
  );
}

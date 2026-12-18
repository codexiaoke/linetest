import { TemplateGenreSchema } from '@linetest/contracts';
import type { Send, WorkView } from '../../../shared/model';
import { FieldLabel, Select } from '../../../shared/ui';
import { genres, SaveTemplateDialog } from './SaveTemplateDialog';

/** 只提取风格，片段、素材和创作指导不随风格保存。 */
export function SaveStyleKitDialog({
  view,
  send,
  close,
}: {
  view: WorkView;
  send: Send;
  close: () => void;
}) {
  return (
    <SaveTemplateDialog
      styleKit
      close={close}
      defaults={{
        name: view.work.metadata.title,
        tagline: '复用这部作品的画面和声音风格',
        description: '沿用当前作品的配色、字幕和人声闪避设置。',
      }}
      save={(details, fields) =>
        send({
          type: 'save_work_as_style_kit',
          ...details,
          genre: TemplateGenreSchema.parse(fields.get('genre')),
        })
      }
    >
      <FieldLabel>
        适用题材
        <Select aria-label="适用题材" name="genre" options={genres} defaultValue="general" />
      </FieldLabel>
    </SaveTemplateDialog>
  );
}

import { TemplateGenreSchema } from '@linetest/contracts';
import type { Send, WorkView } from '../../../shared/model';
import { FieldLabel, Select, TextArea } from '../../../shared/ui';
import { genres, SaveTemplateDialog } from './SaveTemplateDialog';

/** 配方结构由宿主从主轨提取，备注与示例留空时使用宿主建议。 */
export function SaveBlueprintDialog({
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
      blueprint
      close={close}
      defaults={{
        name: view.work.metadata.title,
        tagline: '复用这部作品的节奏与风格',
        description: '按当前主轨的片段顺序和时长安排新画面。',
      }}
      save={(details, fields) =>
        send({
          type: 'save_work_as_blueprint',
          ...details,
          genre: TemplateGenreSchema.parse(fields.get('genre')),
          directorNotes: String(fields.get('directorNotes') ?? '').trim() || undefined,
          examplePrompt: String(fields.get('examplePrompt') ?? '').trim() || undefined,
        })
      }
    >
      <FieldLabel>
        适用题材
        <Select aria-label="适用题材" name="genre" options={genres} defaultValue="general" />
      </FieldLabel>
      <FieldLabel>
        导演备注（可选）
        <TextArea
          name="directorNotes"
          rows={2}
          maxLength={400}
          placeholder="例如，开场先给结果，再拆解过程"
        />
      </FieldLabel>
      <FieldLabel>
        示例指令（可选）
        <TextArea
          name="examplePrompt"
          rows={2}
          maxLength={240}
          placeholder="例如，用这组素材做一条新品介绍短片"
        />
      </FieldLabel>
    </SaveTemplateDialog>
  );
}

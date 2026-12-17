import { useState } from 'react';
import {
  BUILTIN_STYLE_KITS,
  DEFAULT_WORK_VISUAL_THEME,
  findBuiltinStyleKit,
  type AspectRatio,
} from '@linetest/contracts';
import type { Send } from '../../shared/model';
import { primitives } from '../../shared/styles';
import {
  Button,
  Dialog,
  FieldLabel,
  SegmentedControl,
  Select,
  TextArea,
  TextField,
} from '../../shared/ui';

const STYLE_OPTIONS = [
  { value: 'default', label: '默认风格' },
  ...BUILTIN_STYLE_KITS.map(({ id, name, tagline }) => ({
    value: id,
    label: `${name} · ${tagline}`,
  })),
];

/** 创建课程时选择保存目录与统一风格包；成片风格独立于当前工作台外观。 */
export function CreateCourseDialog({ send, close }: { send: Send; close: () => void }) {
  const [title, setTitle] = useState('');
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('16:9');
  const [styleKitId, setStyleKitId] = useState('default');
  const [creating, setCreating] = useState(false);

  return (
    <Dialog title="新建课程" close={close}>
      <form
        className={primitives.form}
        onSubmit={async (event) => {
          event.preventDefault();
          if (creating || !title.trim()) return;
          const description = String(new FormData(event.currentTarget).get('description')).trim();
          const selectedKit =
            styleKitId === 'default' ? undefined : findBuiltinStyleKit(styleKitId);
          setCreating(true);
          try {
            const created = await send({
              type: 'create_course',
              title: title.trim(),
              ...(description ? { description } : {}),
              styleTemplate: {
                aspectRatio,
                fps: { numerator: 30, denominator: 1 },
                visualTheme: selectedKit?.visualTheme ?? DEFAULT_WORK_VISUAL_THEME,
                ...(selectedKit ? { styleKitId: selectedKit.id } : {}),
              },
            });
            if (created) close();
          } finally {
            setCreating(false);
          }
        }}
      >
        <FieldLabel>
          课程标题
          <TextField
            required
            name="title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </FieldLabel>
        <FieldLabel>
          简介（可选）
          <TextArea name="description" rows={3} />
        </FieldLabel>
        <div className={primitives.fieldGroup}>
          <span>成片画幅</span>
          <SegmentedControl
            label="课程成片画幅"
            value={aspectRatio}
            onChange={setAspectRatio}
            options={[
              { value: '16:9', label: '16:9 横屏' },
              { value: '9:16', label: '9:16 竖屏' },
            ]}
          />
        </div>
        <div className={primitives.fieldGroup}>
          <span>成片风格包</span>
          <Select
            aria-label="成片风格包"
            options={STYLE_OPTIONS}
            value={styleKitId}
            onChange={setStyleKitId}
          />
        </div>
        <Button type="submit" variant="primary" size="md" disabled={creating || !title.trim()}>
          {creating ? '正在创建…' : '选择目录并创建'}
        </Button>
      </form>
    </Dialog>
  );
}

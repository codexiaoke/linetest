import { useState } from 'react';
import type { AspectRatio } from '@linetest/contracts';
import type { Send } from '../model/workbench-view';
import { FieldLabel, TextField } from './Field';
import { Button } from './Button';
import { SegmentedControl } from './SegmentedControl';
import s from '../styles/primitives.module.css';
/** 首页和工具栏共用表单草稿，宿主创建成功后才关闭窗口。 */
export function CreateWorkForm({ send, done }: { send: Send; done?: () => void }) {
  const [creating, setCreating] = useState(false),
    [aspect, setAspect] = useState<AspectRatio>('16:9');
  return (
    <form
      className={s.form}
      onSubmit={async (e) => {
        e.preventDefault();
        if (creating) return;
        setCreating(true);
        const fields = new FormData(e.currentTarget);
        try {
          if (
            await send({
              type: 'create_work',
              title: String(fields.get('title')).trim(),
              directory: String(fields.get('directory')).trim(),
              aspectRatio: aspect,
            })
          )
            done?.();
        } finally {
          setCreating(false);
        }
      }}
    >
      <FieldLabel>
        作品标题
        <TextField name="title" required placeholder="输入作品名称" />
      </FieldLabel>
      <FieldLabel>
        作品目录
        <TextField name="directory" required placeholder="输入本机目录的完整路径" />
      </FieldLabel>
      <div className={s.fieldGroup}>
        <span>画幅</span>
        <SegmentedControl
          label="新建作品画幅"
          value={aspect}
          onChange={setAspect}
          options={[
            { value: '16:9', label: '16:9 横屏' },
            { value: '9:16', label: '9:16 竖屏' },
          ]}
        />
      </div>
      <Button type="submit" variant="primary" size="md" disabled={creating}>
        {creating ? '正在创建…' : '创建作品'}
      </Button>
    </form>
  );
}

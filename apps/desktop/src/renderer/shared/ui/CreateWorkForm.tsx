import { useState } from 'react';
import type { AspectRatio } from '@linetest/contracts';
import type { Send } from '../model/workbench-view';
import { FieldLabel, TextField } from './Field';
import { Button } from './Button';
import { SegmentedControl } from './SegmentedControl';
import s from '../styles/primitives.module.css';

/** 首页与工具栏共用的新建作品表单；留空目录时自动呼出系统目录选择器。 */
export function CreateWorkForm({
  send,
  done,
  defaultAspectRatio = '16:9',
}: {
  send: Send;
  done?: () => void;
  defaultAspectRatio?: AspectRatio;
}) {
  const [creating, setCreating] = useState(false),
    [directory, setDirectory] = useState(''),
    [aspect, setAspect] = useState<AspectRatio>(defaultAspectRatio);
  const trimmedDir = directory.trim();
  return (
    <form
      className={s.form}
      onSubmit={async (e) => {
        e.preventDefault();
        if (creating) return;
        setCreating(true);
        const fields = new FormData(e.currentTarget);
        const title = String(fields.get('title')).trim();
        try {
          if (
            await send({
              type: 'create_work',
              title,
              ...(trimmedDir ? { directory: trimmedDir } : {}),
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
        <TextField name="title" required autoFocus placeholder="例如：二分查找交互讲解" />
      </FieldLabel>
      <div className={s.fieldGroup}>
        <span>成片画幅</span>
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
      <FieldLabel>
        保存位置（可选）
        <TextField
          name="directory"
          value={directory}
          onChange={(e) => setDirectory(e.target.value)}
          placeholder="留空将在创建时弹出系统目录选择，也可直接填写路径"
        />
      </FieldLabel>
      <Button type="submit" variant="primary" size="md" disabled={creating}>
        {creating ? '正在创建…' : trimmedDir ? '创建作品' : '选择目录并创建'}
      </Button>
    </form>
  );
}

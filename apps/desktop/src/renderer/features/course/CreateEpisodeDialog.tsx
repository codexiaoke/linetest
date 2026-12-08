import { useState } from 'react';
import type { Send } from '../../shared/model';
import { primitives } from '../../shared/styles';
import { Button, Dialog, FieldLabel, TextField } from '../../shared/ui';

/** 让宿主分配课节目录并将课程模板应用于新课节。 */
export function CreateEpisodeDialog({ send, close }: { send: Send; close: () => void }) {
  const [title, setTitle] = useState('');
  const [creating, setCreating] = useState(false);
  return (
    <Dialog title="新建课节" close={close}>
      <form
        className={primitives.form}
        onSubmit={async (event) => {
          event.preventDefault();
          if (creating || !title.trim()) return;
          setCreating(true);
          try {
            if (
              await send({ type: 'create_course_episode', title: title.trim(), inheritStyle: true })
            )
              close();
          } finally {
            setCreating(false);
          }
        }}
      >
        <FieldLabel>
          课节标题
          <TextField
            required
            name="title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </FieldLabel>
        <small>新课节会继承课程风格模板。</small>
        <Button type="submit" variant="primary" size="md" disabled={creating || !title.trim()}>
          {creating ? '正在创建…' : '创建课节'}
        </Button>
      </form>
    </Dialog>
  );
}

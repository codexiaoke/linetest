import { useState } from 'react';
import type { AspectRatio } from '@linetest/contracts';
import type { Send } from '../model/workbench-view';
import s from '../styles/primitives.module.css';
/** 内联欢迎页和工具栏模态窗口使用同一份新建作品表单。 */
export function CreateWorkForm({ send, done }: { send: Send; done?: () => void }) {
  const [creating, setCreating] = useState(false);
  return (
    <form
      className={s.form}
      onSubmit={async (e) => {
        e.preventDefault();
        if (creating) return;
        setCreating(true);
        const f = new FormData(e.currentTarget);
        const title = String(f.get('title')).trim(),
          directory = String(f.get('directory')).trim();
        if (
          await send({
            type: 'create_work',
            title,
            directory,
            aspectRatio: f.get('aspect') as AspectRatio,
          })
        )
          done?.();
        setCreating(false);
      }}
    >
      <label>
        作品标题
        <input name="title" required placeholder="输入作品名称" />
      </label>
      <label>
        作品目录
        <input name="directory" required placeholder="输入本机目录的完整路径" />
      </label>
      <label>
        画幅
        <select name="aspect">
          <option value="16:9">16:9 横屏</option>
          <option value="9:16">9:16 竖屏</option>
        </select>
      </label>
      <button className={s.primary} disabled={creating}>
        {creating ? '正在创建…' : '创建作品'}
      </button>
    </form>
  );
}

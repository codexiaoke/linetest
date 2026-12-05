import {
  createContext,
  useContext,
  useState,
  useEffect,
  useId,
  useRef,
  type ReactNode,
} from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { Film01Icon } from '@hugeicons/core-free-icons';
import type { AspectRatio, UiTheme, WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from './workbench-model';
import s from './Workbench.module.css';

/** 统一工具图标尺寸；按钮或相邻标题提供可访问名称。 */
export function Icon({ icon, size = 16 }: { icon: typeof Film01Icon; size?: number }) {
  return <HugeiconsIcon icon={icon} size={size} strokeWidth={1.7} aria-hidden="true" />;
}
export function Brand() {
  return (
    <span className={s.brand}>
      <span className={s.brandMark}>
        <Icon icon={Film01Icon} size={20} />
      </span>
      Linetest
    </span>
  );
}
/** 系统偏好由宿主持久化。快照仅返回生效主题，因此选择器单独展示当前外观。 */
export function ThemeSelect({ theme, send }: { theme: WorkbenchSnapshot['uiTheme']; send: Send }) {
  return (
    <select
      aria-label="工作台外观"
      value=""
      onChange={(e) => {
        void send({ type: 'set_ui_theme', uiTheme: e.target.value as UiTheme });
      }}
    >
      <option value="" disabled>
        外观 · {theme === 'dark' ? '暗黑' : '明亮'}
      </option>
      <option value="dark">暗黑</option>
      <option value="light">明亮</option>
      <option value="system">跟随系统</option>
    </select>
  );
}
export const ErrorContext = createContext<{ message: string; dismiss: () => void } | null>(null);
/** 原生模态会使外部控件不可点击，错误条随当前操作显示在窗口内或工作台底部。 */
export function ErrorNotice() {
  const feedback = useContext(ErrorContext);
  if (!feedback?.message) return null;
  return (
    <div className={s.error} role="alert">
      <strong>操作失败</strong>
      <span>{feedback.message}</span>
      <button aria-label="关闭错误提示" onClick={feedback.dismiss}>
        ×
      </button>
    </div>
  );
}
/** 原生模态窗口负责焦点约束、Esc 和关闭后的焦点恢复。 */
export function Dialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog ref={ref} className={s.dialog} aria-labelledby={id} onCancel={close}>
      <header>
        <h2 id={id}>{title}</h2>
        <button aria-label="关闭窗口" onClick={close}>
          ×
        </button>
      </header>
      <ErrorNotice />
      {children}
    </dialog>
  );
}
/** 内联欢迎页和工具栏模态窗口使用同一份新建作品表单。 */
export function CreateForm({ send, done }: { send: Send; done?: () => void }) {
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

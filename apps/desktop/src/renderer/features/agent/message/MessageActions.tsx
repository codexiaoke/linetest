import { useContext, useState, type MouseEvent, type ReactNode } from 'react';
import { ContextMenu, type ContextMenuAction } from '../../../shared/ui';
import { copyText, MessageContext } from './context';
import s from '../stream/ChatMarkdown.module.css';

/** 复制到电子表格时保留单元格边界，不把逗号、引号和换行拆成多列。 */
export function tableText(rows: string[][], csv: boolean) {
  const cell = (value: string) =>
    csv ? '"' + value.replaceAll('"', '""') + '"' : value.replace(/[\t\r\n]+/g, ' ');
  return rows.map((row) => row.map(cell).join(csv ? ',' : '\t')).join(csv ? '\r\n' : '\n');
}

function plainMessage(root: HTMLElement) {
  const body = root.cloneNode(true);
  if (!(body instanceof HTMLElement)) return '';
  body.querySelectorAll('[data-copy-skip]').forEach((el) => el.remove());
  body.querySelectorAll('br').forEach((el) => el.replaceWith('\n'));
  body.querySelectorAll('th,td').forEach((el) => {
    if (el.nextElementSibling) el.append('\t');
  });
  body.querySelectorAll('li').forEach((el) => {
    const parent = el.parentElement;
    const prefix =
      parent instanceof HTMLOListElement
        ? parent.start + Array.from(parent.children).indexOf(el) + '. '
        : '• ';
    el.prepend(prefix);
  });
  body
    .querySelectorAll('p,li,pre,tr,h1,h2,h3,h4,h5,h6,blockquote,hr')
    .forEach((el) => el.append('\n'));
  return body.textContent.trim();
}

function objectActions(
  target: Element,
  actions: ContextMenuAction[],
  copy: (label: string, value: string) => void,
  context: React.ContextType<typeof MessageContext>,
) {
  const path = target.closest<HTMLElement>('[data-chat-path]')?.dataset.chatPath;
  const link = target.closest('a');
  const code = target.closest('pre')?.textContent;
  const table = target.closest('table');
  if (path) {
    copy('复制路径', path);
    const reveal = context?.targets?.file(path)?.reveal;
    if (reveal) actions.push({ label: '在文件夹中显示', run: reveal });
  }
  if (link) copy('复制链接', link.href);
  if (code) copy('复制代码', code);
  if (table) {
    const rows = Array.from(table.rows, (row) => Array.from(row.cells, plainMessage));
    copy('复制表格', tableText(rows, false));
    copy('复制为 CSV', tableText(rows, true));
    copy('复制表格 Markdown', table.parentElement?.dataset.source ?? '');
  }
}

type Popup = { x: number; y: number; actions: ContextMenuAction[] };

/** 工具的原始结果只作纯文本显示，避免解析截断的 JSON 或把输出中的命令转成链接。 */
export function ToolOutput({ text, className }: { text: string; className: string | undefined }) {
  return (
    <MessageActions text={text} variant="output">
      <pre className={className}>{text}</pre>
    </MessageActions>
  );
}

/** 有原生选区或图片时交给桌面菜单。没有选区时，操作范围是鼠标所在的消息正文。 */
export function MessageActions({
  text,
  variant,
  children,
}: {
  text: string;
  variant: 'bubble' | 'muted' | 'prose' | 'output';
  children: ReactNode;
}) {
  const [menu, setMenu] = useState<Popup>();
  const context = useContext(MessageContext);
  const open = (event: MouseEvent<HTMLDivElement>) => {
    const root = event.currentTarget;
    const target = event.target;
    if (!(target instanceof Element) || !root.contains(target) || target.closest('img,video,audio'))
      return;
    if (window.getSelection()?.isCollapsed === false) return;
    event.preventDefault();
    const actions: ContextMenuAction[] = [];
    const copy = (label: string, value: string) => {
      actions.push({
        label,
        run: async () => {
          if (await copyText(value, context?.notify)) context?.notify('已复制');
        },
      });
    };
    if (variant === 'output') {
      copy('复制工具结果', text);
    } else {
      objectActions(target, actions, copy, context);
      const plain = plainMessage(root);
      copy('复制正文', plain || text);
      copy('复制 Markdown', text);
      if (context && variant === 'prose' && plain)
        actions.push({ label: '引用给导演', run: () => context.quote(plain) });
    }
    setMenu({ x: event.clientX, y: event.clientY, actions });
  };
  return (
    <>
      <div className={s.markdown} data-variant={variant} data-chat-text="" onContextMenu={open}>
        {children}
      </div>
      {menu && <ContextMenu {...menu} label="消息操作" close={() => setMenu(undefined)} />}
    </>
  );
}

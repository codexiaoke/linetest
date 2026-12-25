import { useContext, useEffect, useState, type RefObject } from 'react';
import { Button } from '../../../shared/ui';
import { copyText, MessageContext } from './context';
import s from './MessageInline.module.css';

interface SelectionInfo {
  text: string;
  x: number;
  y: number;
  quote: boolean;
}

function readSelection(root: HTMLElement) {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return;
  const text = selection.toString();
  if (!text.trim()) return;
  const start = range.startContainer;
  const source = start instanceof Element ? start : start.parentElement;
  const reply = source?.closest('[data-role="agent"]');
  const quote = Boolean(reply?.contains(range.endContainer));
  const rect = range.getBoundingClientRect();
  const view = root.getBoundingClientRect();
  if (rect.bottom < view.top || rect.top > view.bottom) return;
  const x = Math.max(view.left + 4, Math.min(view.right - 154, rect.left + rect.width / 2 - 58));
  const y = rect.top - view.top > 40 ? rect.top - 38 : Math.min(view.bottom - 34, rect.bottom + 6);
  return { text, x, y, quote };
}

/** 只跟踪当前对话选区。按下操作按钮时保持原生选区，引用追加到草稿，不自动发送。 */
export function SelectionTools({
  listRef,
  pause,
}: {
  listRef: RefObject<HTMLDivElement | null>;
  pause: () => void;
}) {
  const context = useContext(MessageContext);
  const [selection, setSelection] = useState<SelectionInfo>();
  useEffect(() => {
    const root = listRef.current;
    if (!root) return;
    const update = () => {
      const info = readSelection(root);
      if (info) pause();
      setSelection(info);
    };
    document.addEventListener('selectionchange', update);
    root.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      document.removeEventListener('selectionchange', update);
      root.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [listRef, pause]);
  if (!selection || !context) return null;
  return (
    <div
      role="toolbar"
      aria-label="选中文字"
      className={s.actions}
      style={{ left: selection.x, top: selection.y }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <Button
        size="xs"
        onClick={async () => {
          if (await copyText(selection.text, context.notify)) context.notify('已复制');
        }}
      >
        复制
      </Button>
      {selection.quote && (
        <Button size="xs" onClick={() => context.quote(selection.text)}>
          引用给导演
        </Button>
      )}
    </div>
  );
}

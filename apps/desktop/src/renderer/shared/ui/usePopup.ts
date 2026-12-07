import { useLayoutEffect, useRef, useState } from 'react';
/** 顶层浮层保留主题继承，随滚动容器重新定位。点击外部、按 Esc、失焦或切窗均可靠收起并移除监听。 */
export function usePopup() {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const anchor = trigger.current,
      popup = panel.current;
    if (!open || !anchor || !popup) return;
    if (typeof popup.showPopover === 'function' && !popup.matches(':popover-open')) {
      try {
        popup.showPopover();
      } catch {
        // 某些测试环境或重复挂载已处于打开态时忽略，保证外部关闭监听始终注册。
      }
    }
    function position() {
      if (!anchor || !popup) return;
      const r = anchor.getBoundingClientRect();
      const gap = 4;
      const below = window.innerHeight - r.bottom - gap * 2,
        above = r.top - gap * 2;
      popup.style.maxHeight = Math.max(0, Math.max(above, below)) + 'px';
      popup.style.setProperty(
        '--trigger-width',
        Math.min(r.width, window.innerWidth - gap * 2) + 'px',
      );
      const w = popup.offsetWidth,
        h = popup.offsetHeight;
      popup.style.left = Math.max(gap, Math.min(r.left, window.innerWidth - w - gap)) + 'px';
      popup.style.top = (below < h && above > below ? r.top - h - gap : r.bottom + gap) + 'px';
    }
    position();
    const observer =
      typeof ResizeObserver === 'function' ? new ResizeObserver(() => position()) : undefined;
    observer?.observe(popup);
    const dismiss = () => setOpen(false);
    const outside = (e: Event) => {
      if (e.target instanceof Node && !anchor.contains(e.target) && !popup.contains(e.target))
        setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      anchor.focus();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', dismiss);
    window.addEventListener('resize', position);
    document.addEventListener('scroll', position, true);
    return () => {
      observer?.disconnect();
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('mousedown', outside, true);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', dismiss);
      window.removeEventListener('resize', position);
      document.removeEventListener('scroll', position, true);
      if (typeof popup.hidePopover === 'function' && popup.matches(':popover-open')) {
        try {
          popup.hidePopover();
        } catch {
          // 节点已卸载时无需重复关闭。
        }
      }
    };
  }, [open]);
  return { trigger, panel, open, setOpen };
}

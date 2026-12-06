import { useLayoutEffect, useRef, useState } from 'react';
/** 顶层浮层保留主题继承，随滚动容器重新定位。离开触发器和菜单后收起并移除监听。 */
export function usePopup() {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const anchor = trigger.current,
      popup = panel.current;
    if (!open || !anchor || !popup) return;
    popup.showPopover();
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
    const outside = (e: Event) => {
      if (e.target instanceof Node && !anchor.contains(e.target) && !popup.contains(e.target))
        setOpen(false);
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    window.addEventListener('resize', position);
    document.addEventListener('scroll', position, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
      window.removeEventListener('resize', position);
      document.removeEventListener('scroll', position, true);
      if (popup.matches(':popover-open')) popup.hidePopover();
    };
  }, [open]);
  return { trigger, panel, open, setOpen };
}

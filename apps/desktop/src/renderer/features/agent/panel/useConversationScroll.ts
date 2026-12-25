import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
  type UIEvent,
  type WheelEvent,
} from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';

const useSyncEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function useFollowResizeObserver(opts: {
  listRef: RefObject<HTMLDivElement | null>;
  timelineRef: RefObject<HTMLDivElement | null>;
  followRef: MutableRefObject<boolean>;
  busyRef: MutableRefObject<boolean>;
  messageCount: number;
  lockToBottom: (el: HTMLDivElement, behavior?: ScrollBehavior) => void;
  setShowScrollBottom: (show: boolean) => void;
}) {
  const {
    listRef,
    timelineRef,
    followRef,
    busyRef,
    messageCount,
    lockToBottom,
    setShowScrollBottom,
  } = opts;
  // 流式输出期间或仅视口高度变化（如添加附件/调整栏宽）时保持锁底；空闲浏览时展开折叠项不强行拉底。
  useEffect(() => {
    const el = listRef.current;
    const content = timelineRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const contentResized = Boolean(content && entries.some((entry) => entry.target === content));
      if (followRef.current && (busyRef.current || !contentResized)) {
        lockToBottom(el, 'auto');
      } else {
        setShowScrollBottom(el.scrollHeight - el.clientHeight - el.scrollTop > 40);
      }
    });
    observer.observe(el);
    if (content) observer.observe(content);
    return () => observer.disconnect();
  }, [listRef, timelineRef, followRef, busyRef, messageCount, lockToBottom, setShowScrollBottom]);
}

function updateScrollFollow(
  el: HTMLDivElement,
  refs: {
    programmatic: MutableRefObject<boolean>;
    follow: MutableRefObject<boolean>;
    lastTop: MutableRefObject<number>;
  },
  setShowScrollBottom: (show: boolean) => void,
): void {
  const currentTop = el.scrollTop;
  const distFromBottom = el.scrollHeight - el.clientHeight - currentTop;
  if (!refs.programmatic.current) {
    if (distFromBottom <= 32) {
      refs.follow.current = true;
      setShowScrollBottom(false);
    } else if (currentTop < refs.lastTop.current - 2) {
      refs.follow.current = false;
      setShowScrollBottom(distFromBottom > 40);
    } else if (!refs.follow.current) {
      setShowScrollBottom(distFromBottom > 40);
    }
  }
  refs.lastTop.current = currentTop;
}

/** 管理对话消息区的自动锁底、用户上滑暂停跟随与“滚动到底部”浮钮状态。 */
export function useConversationScroll(
  messages: WorkbenchSnapshot['session']['messages'],
  busy: boolean,
  tasks?: WorkbenchSnapshot['session']['assistantTasks'],
) {
  const listRef = useRef<HTMLDivElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const lastScrollTop = useRef(0);
  const programmaticScroll = useRef(false);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const lockToBottom = useCallback((el: HTMLDivElement, behavior: ScrollBehavior = 'auto') => {
    programmaticScroll.current = true;
    const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
    if (behavior === 'smooth' && typeof el.scrollTo === 'function') {
      el.scrollTo({ top: maxTop, behavior: 'smooth' });
    } else {
      el.scrollTop = maxTop;
    }
    lastScrollTop.current = el.scrollTop;
    setShowScrollBottom(false);
    window.requestAnimationFrame(() => {
      programmaticScroll.current = false;
    });
  }, []);

  const scrollToBottom = useCallback(
    (behavior: ScrollBehavior = 'auto') => {
      const el = listRef.current;
      if (!el) return;
      followRef.current = true;
      lockToBottom(el, behavior);
    },
    [lockToBottom],
  );

  // 流式输出和消息追加时同步锁底；避免因高度突增被 onScroll 误判为用户上滑。
  useSyncEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (followRef.current) lockToBottom(el, 'auto');
    else setShowScrollBottom(el.scrollHeight - el.clientHeight - el.scrollTop > 40);
  }, [messages, busy, tasks, lockToBottom]);

  useFollowResizeObserver({
    listRef,
    timelineRef,
    followRef,
    busyRef,
    messageCount: messages.length + (tasks?.length ?? 0),
    lockToBottom,
    setShowScrollBottom,
  });

  const onWheel = useCallback((e: WheelEvent<HTMLDivElement>) => {
    if (e.deltaY >= 0) return;
    followRef.current = false;
    const el = e.currentTarget;
    setShowScrollBottom(el.scrollHeight - el.clientHeight - el.scrollTop > 40);
  }, []);

  const onScroll = useCallback((e: UIEvent<HTMLDivElement>) => {
    updateScrollFollow(
      e.currentTarget,
      { programmatic: programmaticScroll, follow: followRef, lastTop: lastScrollTop },
      setShowScrollBottom,
    );
  }, []);

  const disableFollow = useCallback(() => {
    followRef.current = false;
  }, []);

  return {
    listRef,
    timelineRef,
    showScrollBottom,
    scrollToBottom,
    onWheel,
    onScroll,
    disableFollow,
  };
}

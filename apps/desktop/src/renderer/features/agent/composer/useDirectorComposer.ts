import { useMemo, useRef, useState } from 'react';
import { promptReferenceKey } from '@linetest/contracts';
import type { DraftReference } from '../../../shared/model';

interface SelectionItem {
  readonly key: string;
  readonly ref: DraftReference;
  /** 同一次选中不随片段改名而变化，发送或移除后置空。 */
  readonly pendingId: symbol | null;
}

/** 时间轴刷新只同步标签，取消再选才会产生新的待发引用。 */
function syncSelection(current: SelectionItem[], refs: DraftReference[]) {
  const previous = new Map(current.map((item) => [item.key, item]));
  const next = refs.map((ref) => {
    const key = promptReferenceKey(ref);
    const item = previous.get(key);
    if (!item) return { key, ref, pendingId: Symbol(key) };
    return item.ref.label === ref.label ? item : { ...item, ref };
  });
  return next.length === current.length && next.every((item, index) => item === current[index])
    ? current
    : next;
}

/** 工作台卸载即丢弃引用草稿，发送和手动移除都不改变时间轴上的实际选择。 */
export function useDirectorComposer(reveal: () => void) {
  const [manual, setManual] = useState<DraftReference[]>([]);
  const [selection, setSelection] = useState<SelectionItem[]>([]);
  const [focusRequest, setFocusRequest] = useState(0);
  // 侧栏折叠时输入框不可用，按点击顺序留到下次聚焦时再交给草稿。
  const suggestions = useRef<string[]>([]);
  const api = useMemo(() => {
    function focus() {
      reveal();
      setFocusRequest((value) => value + 1);
    }
    return {
      suggest(text: string) {
        suggestions.current.push(text);
        focus();
      },
      addReference(ref: DraftReference) {
        const key = promptReferenceKey(ref);
        setManual((current) =>
          current.some((item) => promptReferenceKey(item) === key) ? current : [...current, ref],
        );
        focus();
      },
      setSelectionReferences(refs: DraftReference[]) {
        setSelection((current) => syncSelection(current, refs));
      },
    };
  }, [reveal]);
  const selected = selection.filter((item) => item.pendingId !== null);
  const selectedKeys = new Set(selected.map((item) => item.key));
  const references = [
    ...manual.filter((item) => !selectedKeys.has(promptReferenceKey(item))),
    ...selected.map((item) => item.ref),
  ];
  function hideSelection(items: SelectionItem[]) {
    if (!items.length) return;
    // 排队回执可能晚于重新选择，不能按片段或时间段的键清掉新引用。
    const ids = new Set(items.map((item) => item.pendingId));
    setSelection((current) =>
      current.map((item) => (ids.has(item.pendingId) ? { ...item, pendingId: null } : item)),
    );
  }
  return {
    api,
    focusRequest,
    takeSuggestions() {
      return suggestions.current.splice(0).join('\n');
    },
    references,
    selectedKeys,
    remove(key: string) {
      setManual((current) => current.filter((item) => promptReferenceKey(item) !== key));
      hideSelection(selected.filter((item) => item.key === key));
    },
    sent() {
      setManual((current) => current.filter((item) => !manual.includes(item)));
      hideSelection(selected);
    },
  };
}

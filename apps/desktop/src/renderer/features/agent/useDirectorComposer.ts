import { useMemo, useRef, useState } from 'react';
import { promptReferenceKey } from '@linetest/contracts';
import type { DraftReference } from '../../shared/model';

/** 工作台卸载即丢弃草稿。选中项手动移除后，在取消选择前不因快照刷新而重新出现。 */
export function useDirectorComposer(reveal: () => void) {
  const [manual, setManual] = useState<DraftReference[]>([]);
  const [selection, setSelection] = useState<DraftReference[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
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
        setSelection((current) =>
          current.length === refs.length &&
          current.every((item, index) => {
            const next = refs[index];
            return (
              next &&
              promptReferenceKey(item) === promptReferenceKey(next) &&
              item.label === next.label
            );
          })
            ? current
            : refs,
        );
        setHidden((current) =>
          current.length
            ? current.filter((key) => refs.some((item) => promptReferenceKey(item) === key))
            : current,
        );
      },
    };
  }, [reveal]);
  const selected = selection.filter((item) => !hidden.includes(promptReferenceKey(item)));
  const selectedKeys = new Set(selected.map(promptReferenceKey));
  const references = [
    ...manual.filter((item) => !selectedKeys.has(promptReferenceKey(item))),
    ...selected,
  ];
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
      if (selectedKeys.has(key)) setHidden((current) => [...current, key]);
    },
    // 已发出的选中项按手动移除处理，避免快照刷新后重复附到下一句。
    sent() {
      setManual((current) => current.filter((item) => !manual.includes(item)));
      if (selectedKeys.size) setHidden((current) => [...current, ...selectedKeys]);
    },
  };
}

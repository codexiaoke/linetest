import { useMemo, useState } from 'react';
import { promptReferenceKey } from '@linetest/contracts';
import type { DraftReference } from '../../shared/model';

/** 工作台卸载即丢弃草稿。选中项手动移除后，在取消选择前不因快照刷新而重新出现。 */
export function useDirectorComposer(reveal: () => void) {
  const [manual, setManual] = useState<DraftReference[]>([]);
  const [selection, setSelection] = useState<DraftReference[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [focusRequest, setFocusRequest] = useState(0);
  const api = useMemo(
    () => ({
      addReference(ref: DraftReference) {
        const key = promptReferenceKey(ref);
        setManual((current) =>
          current.some((item) => promptReferenceKey(item) === key) ? current : [...current, ref],
        );
        reveal();
        setFocusRequest((value) => value + 1);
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
    }),
    [reveal],
  );
  const selected = selection.filter((item) => !hidden.includes(promptReferenceKey(item)));
  const selectedKeys = new Set(selected.map(promptReferenceKey));
  const references = [
    ...manual.filter((item) => !selectedKeys.has(promptReferenceKey(item))),
    ...selected,
  ];
  return {
    api,
    focusRequest,
    references,
    selectedKeys,
    remove(key: string) {
      setManual((current) => current.filter((item) => promptReferenceKey(item) !== key));
      if (selectedKeys.has(key)) setHidden((current) => [...current, key]);
    },
    // 生成过程中仍可继续引用，成功回执只能清除本次实际发出的手动项。
    sent() {
      setManual((current) => current.filter((item) => !manual.includes(item)));
    },
  };
}

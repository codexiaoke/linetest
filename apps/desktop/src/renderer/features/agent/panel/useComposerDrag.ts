import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';

const INLINE_DOC_EXT_RE = /\.(md|markdown|txt|srt|vtt|json|csv|ya?ml)$/i;

export function classifyDroppedFiles(files: readonly File[]) {
  const paths: string[] = [];
  const inlineImages: File[] = [];
  const inlineDocs: File[] = [];
  const unsupported: string[] = [];
  for (const file of files) {
    let localPath = '';
    try {
      localPath = window.linetest.getPathForFile?.(file) ?? '';
    } catch {
      // 跨应用或浏览器直接拖入的内存文件无本地路径，回退到下方内存读取分支。
    }
    if (localPath) {
      paths.push(localPath);
      continue;
    }
    if (file.type.startsWith('image/')) inlineImages.push(file);
    else if (file.type.startsWith('text/') || INLINE_DOC_EXT_RE.test(file.name)) {
      inlineDocs.push(file);
    } else {
      unsupported.push(file.name || '未命名文件');
    }
  }
  return { paths, inlineImages, inlineDocs, unsupported };
}

function hasDraggedFiles(e: DragEvent<HTMLElement>): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes('Files');
}

/** 管理整个导演侧栏的拖拽文件计数、遮罩显示与文件落点事件。 */
export function useComposerDrag(
  viewStatus: WorkbenchSnapshot['view']['status'],
  onDropFiles: (files: readonly File[]) => void,
) {
  const [dragOver, setDragOver] = useState(false);
  const dragDepthRef = useRef(0);

  useEffect(() => {
    if (!dragOver) return;
    function resetDrag() {
      dragDepthRef.current = 0;
      setDragOver(false);
    }
    window.addEventListener('dragend', resetDrag);
    return () => window.removeEventListener('dragend', resetDrag);
  }, [dragOver]);

  const onDragEnter = useCallback(
    (e: DragEvent<HTMLElement>) => {
      if (viewStatus === 'empty' || !hasDraggedFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
      dragDepthRef.current += 1;
      setDragOver(true);
    },
    [viewStatus],
  );

  const onDragOver = useCallback(
    (e: DragEvent<HTMLElement>) => {
      if (viewStatus === 'empty' || !hasDraggedFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
    },
    [viewStatus],
  );

  const onDragLeave = useCallback(
    (e: DragEvent<HTMLElement>) => {
      if (!dragOver) return;
      e.preventDefault();
      e.stopPropagation();
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setDragOver(false);
    },
    [dragOver],
  );

  const onDrop = useCallback(
    (e: DragEvent<HTMLElement>) => {
      dragDepthRef.current = 0;
      setDragOver(false);
      if (viewStatus === 'empty') return;
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      onDropFiles(files);
    },
    [viewStatus, onDropFiles],
  );

  return { dragOver, dragHandlers: { onDragEnter, onDragOver, onDragLeave, onDrop } };
}

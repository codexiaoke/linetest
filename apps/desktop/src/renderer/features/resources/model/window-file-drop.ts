import type { RefObject } from 'react';
import type { Send } from '../../../shared/model';

interface WindowFileDropOptions {
  sectionRef: RefObject<HTMLElement | null>;
  editable: boolean;
  send: Send;
  setDragging: (dragging: boolean) => void;
}

/** 已被右侧 AI 导演等内层投放区接管时不再覆写 dropEffect。 */
function isDelegatedFileDrag(event: DragEvent): boolean {
  if (event.defaultPrevented) return true;
  return (
    typeof Element !== 'undefined' &&
    event.target instanceof Element &&
    Boolean(event.target.closest('#agent-sidebar'))
  );
}

function isInsideResourceDropZone(
  event: DragEvent,
  section: HTMLElement | null,
  editable: boolean,
): boolean {
  if (!editable || typeof Node === 'undefined' || !(event.target instanceof Node)) return false;
  return Boolean(section?.contains(event.target));
}

function readDroppedFilePaths(files: FileList): string[] {
  return Array.from(files, (file) => {
    try {
      return window.linetest.getPathForFile?.(file) ?? '';
    } catch {
      return '';
    }
  }).filter(Boolean);
}

/** 系统拖入文件时阻止 Chromium 直接打开文件，并在投放至资源区时导入素材库。 */
export function installWindowFileDrop({
  sectionRef,
  editable,
  send,
  setDragging,
}: WindowFileDropOptions): () => void {
  function drag(event: DragEvent) {
    const transfer = event.dataTransfer;
    if (!transfer || !Array.from(transfer.types).includes('Files')) return;
    if (isDelegatedFileDrag(event)) {
      setDragging(false);
      return;
    }
    event.preventDefault();
    const inside = isInsideResourceDropZone(event, sectionRef.current, editable);
    transfer.dropEffect = inside ? 'copy' : 'none';
    setDragging(inside && event.type !== 'drop');
    if (!inside || event.type !== 'drop') return;
    const filePaths = readDroppedFilePaths(transfer.files);
    if (filePaths.length) void send({ type: 'import_asset', filePaths });
  }

  function leave(event: DragEvent) {
    const inside =
      event.relatedTarget instanceof Node &&
      Boolean(sectionRef.current?.contains(event.relatedTarget));
    if (!inside) setDragging(false);
  }

  window.addEventListener('dragenter', drag);
  window.addEventListener('dragover', drag);
  window.addEventListener('drop', drag);
  window.addEventListener('dragleave', leave);
  return () => {
    window.removeEventListener('dragenter', drag);
    window.removeEventListener('dragover', drag);
    window.removeEventListener('drop', drag);
    window.removeEventListener('dragleave', leave);
  };
}

import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { MAX_PROMPT_ATTACHMENTS, type WorkbenchSnapshot } from '@linetest/contracts';
import { userError } from '../../../shared/model';
import type { DraftAttachment } from '../composer/composer-skills';
import type { useDirectorComposer } from '../composer/useDirectorComposer';
import { encodePastedImage } from './panel-helpers';
import { classifyDroppedFiles, useComposerDrag } from './useComposerDrag';

interface UseComposerFilesOptions {
  readonly viewStatus: WorkbenchSnapshot['view']['status'];
  readonly composer: ReturnType<typeof useDirectorComposer> | undefined;
  readonly onClosePlus: () => void;
  readonly onFocusInput: () => void;
}

type SetAttachments = Dispatch<SetStateAction<DraftAttachment[]>>;
type SetNotice = (notice: string | null) => void;

function makeAttachmentId(prefix: 'doc' | 'img'): string {
  return `${prefix}:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`;
}

function appendAttachmentItem(
  setAttachments: SetAttachments,
  setNotice: SetNotice,
  build: (prev: readonly DraftAttachment[]) => DraftAttachment,
): void {
  setAttachments((prev) => {
    if (prev.length >= MAX_PROMPT_ATTACHMENTS) {
      setNotice(`单轮最多附带 ${MAX_PROMPT_ATTACHMENTS} 个文件或参考图`);
      return prev;
    }
    return [...prev, build(prev)];
  });
}

async function runIntakeFiles(
  input: { paths?: string[]; mode?: 'files' | 'folder' } | undefined,
  deps: {
    composer: ReturnType<typeof useDirectorComposer> | undefined;
    setAttachments: SetAttachments;
    setNotice: SetNotice;
    onFocusInput: () => void;
  },
): Promise<void> {
  const res = await window.linetest.intakeComposerFiles?.(input);
  if (!res) return;
  for (const asset of res.assets) {
    deps.composer?.api.addReference({ kind: 'asset', assetId: asset.assetId, label: asset.label });
  }
  if (res.documents.length > 0) {
    deps.setAttachments((prev) => {
      const next = [...prev];
      for (const doc of res.documents) {
        if (next.length >= MAX_PROMPT_ATTACHMENTS) break;
        next.push({
          id: makeAttachmentId('doc'),
          kind: 'document',
          name: doc.name,
          text: doc.text,
          bytes: doc.bytes,
        });
      }
      return next;
    });
  }
  const notes: string[] = [];
  if (res.folders.length > 0) {
    notes.push(`已关联文件夹「${res.folders.map((f) => f.name).join('、')}」`);
  }
  if (res.skipped.length > 0) {
    notes.push(`已跳过不支持的文件：${res.skipped.slice(0, 3).join('、')}`);
  }
  if (notes.length > 0) deps.setNotice(notes.join(' · '));
  deps.onFocusInput();
}

async function pasteImageFiles(
  imageFiles: readonly File[],
  setAttachments: SetAttachments,
  setNotice: SetNotice,
): Promise<void> {
  for (const file of imageFiles) {
    try {
      const encoded = await encodePastedImage(file);
      appendAttachmentItem(setAttachments, setNotice, (prev) => {
        const ext = encoded.mimeType === 'image/jpeg' ? '.jpg' : '.png';
        const name =
          file.name && file.name !== 'image.png'
            ? file.name
            : `参考截图-${prev.filter((a) => a.kind === 'image').length + 1}${ext}`;
        return {
          id: makeAttachmentId('img'),
          kind: 'image',
          name,
          mimeType: encoded.mimeType,
          data: encoded.data,
          previewUrl: encoded.previewUrl,
        };
      });
    } catch (err) {
      setNotice(userError(err, '无法读取粘贴的图片'));
    }
  }
}

async function readInlineDocFiles(
  docs: readonly File[],
  setAttachments: SetAttachments,
  setNotice: SetNotice,
): Promise<void> {
  for (const file of docs) {
    try {
      const text = (await file.text()).slice(0, 32 * 1024).trim();
      if (!text) continue;
      appendAttachmentItem(setAttachments, setNotice, () => ({
        id: makeAttachmentId('doc'),
        kind: 'document',
        name: file.name || '文稿.txt',
        text,
        bytes: file.size,
      }));
    } catch {
      setNotice(`无法读取文稿「${file.name || '未命名'}」`);
    }
  }
}

function useAutoClearNotice(notice: string | null, clear: () => void): void {
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(clear, 3600);
    return () => window.clearTimeout(timer);
  }, [notice, clear]);
}

/** 管理输入框的临时文件附件、粘贴参考图、拖拽接收及轻提示通知。 */
export function useComposerFiles({
  viewStatus,
  composer,
  onClosePlus,
  onFocusInput,
}: UseComposerFilesOptions) {
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
  const [convertingAttId, setConvertingAttId] = useState<string | null>(null);
  const [composerNotice, setComposerNotice] = useState<string | null>(null);
  const clearNotice = useCallback(() => setComposerNotice(null), []);
  useAutoClearNotice(composerNotice, clearNotice);

  const intakeFiles = useCallback(
    async (input?: { paths?: string[]; mode?: 'files' | 'folder' }) => {
      if (viewStatus === 'empty' || !window.linetest.intakeComposerFiles) return;
      onClosePlus();
      try {
        await runIntakeFiles(input, {
          composer,
          setAttachments,
          setNotice: setComposerNotice,
          onFocusInput,
        });
      } catch (err) {
        setComposerNotice(userError(err, '添加文件失败，请重试。'));
      }
    },
    [viewStatus, composer, onClosePlus, onFocusInput],
  );

  const handlePasteImages = useCallback((imageFiles: readonly File[]) => {
    void pasteImageFiles(imageFiles, setAttachments, setComposerNotice);
  }, []);

  const handleConvertImageToAsset = useCallback(
    async (att: Extract<DraftAttachment, { kind: 'image' }>) => {
      if (!window.linetest.savePastedImageAsset) return;
      setConvertingAttId(att.id);
      try {
        const saved = await window.linetest.savePastedImageAsset({
          name: att.name,
          mimeType: att.mimeType,
          data: att.data,
        });
        setAttachments((prev) => prev.filter((item) => item.id !== att.id));
        composer?.api.addReference({ kind: 'asset', assetId: saved.assetId, label: saved.label });
        setComposerNotice(`已转存为图片素材「${saved.label}」`);
      } catch (err) {
        setComposerNotice(userError(err, '转存为素材失败，请重试。'));
      } finally {
        setConvertingAttId(null);
      }
    },
    [composer],
  );

  const handleDroppedFiles = useCallback(
    (files: readonly File[]) => {
      const { paths, inlineImages, inlineDocs, unsupported } = classifyDroppedFiles(files);
      if (paths.length > 0) void intakeFiles({ paths });
      if (inlineImages.length > 0) handlePasteImages(inlineImages);
      if (inlineDocs.length > 0)
        void readInlineDocFiles(inlineDocs, setAttachments, setComposerNotice);
      if (unsupported.length > 0) {
        setComposerNotice(`暂不支持直接拖入：${unsupported.slice(0, 3).join('、')}`);
      }
    },
    [intakeFiles, handlePasteImages],
  );

  const { dragOver, dragHandlers } = useComposerDrag(viewStatus, handleDroppedFiles);

  return {
    attachments,
    setAttachments,
    convertingAttId,
    composerNotice,
    setComposerNotice,
    dragOver,
    intakeFiles,
    handlePasteImages,
    handleConvertImageToAsset,
    dragHandlers,
  };
}

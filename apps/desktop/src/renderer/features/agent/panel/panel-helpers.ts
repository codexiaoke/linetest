import {
  promptReferenceKey,
  type CanvasSelectionContext,
  type VoiceNoteTarget,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import { frameTick, type ClipView } from '../../../shared/model';
import { workKey } from '../../../shared/state';
import type { useDirectorComposer } from '../composer/useDirectorComposer';
import type { Card } from '../review/card-responses';

export const AGENT_DISPLAY_NAMES: Record<string, string> = {
  builtin: 'Linetest',
  codex: 'Codex',
  pi: 'Pi',
  claude: 'Claude',
  opencode: 'OpenCode',
  gemini: 'Gemini',
  antigravity: 'Antigravity',
};

export function agentDisplayName(agentId: string | undefined): string {
  if (!agentId) return 'AI 导演';
  return AGENT_DISPLAY_NAMES[agentId] ?? agentId;
}

export const CONNECTION_LABELS = {
  disconnected: '未连接',
  connecting: '连接中',
  ready: '已连接',
  failed: '连接失败',
} as const;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === 'string'
        ? resolve(reader.result)
        : reject(new Error('读取图片失败'));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

function decodeImageElement(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('无法解码粘贴的图片'));
    el.src = dataUrl;
  });
}

/** 将粘贴板图片缩放至长边 ≤ 1600px 并编码为 PNG/JPEG base64，兼顾清晰度与传输速度。 */
export async function encodePastedImage(file: File): Promise<{
  mimeType: 'image/png' | 'image/jpeg';
  data: string;
  previewUrl: string;
}> {
  const dataUrl = await readFileAsDataUrl(file);
  const img = await decodeImageElement(dataUrl);
  const maxEdge = 1600;
  const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
  const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    const rawMime: 'image/png' | 'image/jpeg' =
      file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    return {
      mimeType: rawMime,
      data: dataUrl.slice(dataUrl.indexOf(',') + 1),
      previewUrl: dataUrl,
    };
  }
  ctx.drawImage(img, 0, 0, w, h);
  const preferJpeg = file.type === 'image/jpeg' || w * h > 900_000;
  const mimeType: 'image/png' | 'image/jpeg' = preferJpeg ? 'image/jpeg' : 'image/png';
  const outUrl = canvas.toDataURL(mimeType, preferJpeg ? 0.88 : undefined);
  return { mimeType, data: outUrl.slice(outUrl.indexOf(',') + 1), previewUrl: outUrl };
}

export function reviewScope({ view, session }: WorkbenchSnapshot): string | undefined {
  if (view.status !== 'empty') {
    return JSON.stringify([
      view.workDirectory,
      view.work.metadata.id,
      session.activeConversationId,
    ]);
  }
  return undefined;
}

/** send 返回 false 既可能是拒收，也可能是入库后回合报错。直接查宿主，避免快照推送尚未渲染。 */
export async function promptWasRejected(
  before: WorkbenchSnapshot,
  voiceDraft: boolean,
): Promise<boolean> {
  const latest = await window.linetest.getSnapshot().catch(() => undefined);
  if (!latest || workKey(latest.view) !== workKey(before.view)) return false;
  const { activeConversationId, messages } = before.session;
  // 首次连接失败也可能因系统提示而创建会话。
  if (
    (voiceDraft || activeConversationId) &&
    latest.session.activeConversationId !== activeConversationId
  ) {
    return false;
  }
  return (
    latest.session.messages.findLast((m) => m.role === 'user')?.id ===
    messages.findLast((m) => m.role === 'user')?.id
  );
}

export function modificationCards(messages: WorkbenchSnapshot['session']['messages']): Card[] {
  return messages.flatMap(({ items }) =>
    items.flatMap((item) => (item.kind === 'modification' ? [item.card] : [])),
  );
}

export interface QuickActionItem {
  readonly label: string;
  readonly prompt: string;
}

/** 已有作品且尚未开启本轮对话时，按作品实际状态生成 3–4 条可直接点击的常用指令。 */
export function buildQuickActions(
  view: WorkbenchSnapshot['view'],
  isEmptyWork: boolean,
  clip?: ClipView,
): QuickActionItem[] {
  if (view.status === 'empty' || isEmptyWork) return [];
  const actions: QuickActionItem[] = [];
  const openNotes = view.work.annotations.filter((n) => n.status === 'open').length;
  if (openNotes > 0) {
    actions.push({
      label: `处理全部 ${openNotes} 条待办批注`,
      prompt: '请查看当前作品里所有待处理的批注，按优先级帮我逐一优化并给出修改方案。',
    });
  }
  if (clip) {
    const title = clip.title.trim() || '当前片段';
    actions.push({
      label: `优化「${title}」的节奏与画面`,
      prompt: `帮我优化「${title}」的节奏、画面构图和视觉衔接，让它更有质感。`,
    });
  }
  const hasAudio = view.work.tracks.some((t) => t.kind === 'audio' && t.clips.length > 0);
  if (!hasAudio) {
    actions.push({
      label: '加一首合适的底乐并自动闪避人声',
      prompt: '帮我选一首贴合这条片子氛围的底乐，人声出来时自动压低背景音量。',
    });
  }
  actions.push(
    view.work.aspectRatio === '16:9'
      ? {
          label: '检查字幕高亮与 9:16 竖屏适配',
          prompt: '帮我检查全片字幕关键词高亮，并看看 9:16 竖屏下有没有遮挡或需要微调的地方。',
        }
      : {
          label: '精修竖屏字幕重点与画面转场',
          prompt: '帮我精修这条竖屏视频的字幕关键词高亮、避让构图和镜头之间的转场衔接。',
        },
  );
  if (actions.length < 3) {
    actions.push({
      label: '给全片节奏和开头做一轮精剪',
      prompt: '帮我通看一遍当前作品的开头吸引力和整体节奏，给出一版精剪优化方案。',
    });
  }
  return actions.slice(0, 4);
}

export function isPreviewOnlyVoiceNote(
  voiceNote: VoiceNoteTarget | undefined,
  view: WorkbenchSnapshot['view'],
): boolean {
  if (
    !voiceNote ||
    view.status !== 'preview' ||
    voiceNote.previewId !== (view.cardId ?? view.planId) ||
    view.baseDurationTicks === undefined
  ) {
    return false;
  }
  return 'range' in voiceNote
    ? voiceNote.range.endTick > view.baseDurationTicks
    : frameTick(voiceNote.frameIndex, view.work.fps) >= view.baseDurationTicks;
}

export function freezeVoiceTarget(input: {
  workId: string | undefined;
  activeConversationId: string | undefined;
  view: WorkbenchSnapshot['view'];
  selection: CanvasSelectionContext | undefined;
  composer: ReturnType<typeof useDirectorComposer> | undefined;
  frame: number;
  pauseForVoice: (() => boolean) | undefined;
}): VoiceNoteTarget | undefined {
  const { workId, activeConversationId, view, selection, composer, frame, pauseForVoice } = input;
  if (!workId) return undefined;
  const playing = pauseForVoice?.();
  const scope = {
    workId,
    conversationId: activeConversationId,
    ...(view.status === 'preview' && { previewId: view.cardId ?? view.planId }),
  };
  if (selection?.region) {
    return { ...scope, frameIndex: selection.frameIndex, region: selection.region };
  }
  const selected = composer?.references.find(
    (ref) => ref.kind === 'range' && composer.selectedKeys.has(promptReferenceKey(ref)),
  );
  if (selected?.kind === 'range') return { ...scope, range: selected.range };
  return playing ? { ...scope, frameIndex: frame } : undefined;
}

export function computePanelCapabilities(input: {
  viewStatus: WorkbenchSnapshot['view']['status'];
  connectionStatus: WorkbenchSnapshot['session']['connection']['status'];
  busy: boolean;
  capturing: boolean;
  tooMany: boolean;
  voiceBusy: boolean;
  missingKey: boolean;
  needsDisclosure: boolean;
  hasDraftPayload: boolean;
}) {
  const canSend =
    !input.tooMany &&
    !input.voiceBusy &&
    !input.missingKey &&
    !input.needsDisclosure &&
    !input.busy &&
    !input.capturing &&
    input.hasDraftPayload &&
    input.viewStatus !== 'empty';
  const canReconnect =
    input.viewStatus !== 'empty' &&
    !input.busy &&
    (input.connectionStatus === 'failed' || input.connectionStatus === 'disconnected');
  return { canSend, canReconnect };
}

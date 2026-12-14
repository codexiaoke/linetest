import { Link } from 'react-router';
import { BUILTIN_DISCLOSURE } from './BuiltinDirectorSettings';
import { Button, Icon, TextArea } from '../../shared/ui';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { useDirectorComposer } from './useDirectorComposer';
import { VoiceButton, VoiceStatus, VoiceNoteChip } from './VoiceInput';
import { useVoiceInput } from './useVoiceInput';
import { ReferenceChips } from './ReferenceChips';
import {
  MAX_PROMPT_ATTACHMENTS,
  MAX_PROMPT_REFERENCES,
  MAX_PROMPT_SKILLS,
  type CanvasSelectionContext,
  type DirectorSkillSummary,
  type PromptAttachment,
  type PromptReference,
  type VoiceNoteTarget,
  promptReferenceKey,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import {
  AiChat02Icon,
  ArrowDown01Icon,
  Cancel01Icon,
  Clock01Icon,
  Copy01Icon,
  Delete02Icon,
  Edit02Icon,
  PlusSignIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons';
import { userError, frameTick, type ClipView, type Send } from '../../shared/model';
import { workKey } from '../../shared/state';
import { PermissionDock } from './PermissionDock';
import { ChatItemView } from './ChatItemView';
import { ChatMarkdown } from './ChatMarkdown';
import { AgentModelPicker } from './AgentModelPicker';
import { AgentPermissionPicker } from './AgentPermissionPicker';
import { AgentSettingsView } from './AgentSettingsView';
import { DirectorStart } from './DirectorActions';
import {
  displayDirectorPrompt,
  formatDirectorPrompt,
  isDirectorWorkEmpty,
} from './director-presets';
import { SettledModificationsGroup } from './ModificationCardView';
import { PlanCardView } from './PlanCardView';
import { ModificationReviewBar } from './ModificationReviewBar';
import type { Card } from './card-responses';
import { ProviderGlyph } from './ProviderGlyph';
import {
  buildTurnCardSections,
  formatClockTime,
  groupTimelineBlocks,
  groupPlans,
  supersededChains,
} from './turn-timeline';
import { WorkLogGroup } from './WorkLogGroup';
import {
  buildMentionOptions,
  ComposerAttachmentStrip,
  ComposerCommandPalette,
  ComposerDropOverlay,
  ComposerPlusMenu,
  detectCommandTrigger,
  filterSkills,
  UserMessageTags,
  type ComposerCommandTrigger,
  type DraftAttachment,
  type MentionOption,
} from './ComposerMenus';

import s from './AgentPanel.module.css';
import cards from './ChatCards.module.css';

const AGENT_DISPLAY_NAMES: Record<string, string> = {
  builtin: 'Linetest',
  codex: 'Codex',
  pi: 'Pi',
  claude: 'Claude',
  opencode: 'OpenCode',
  gemini: 'Gemini',
};

function agentDisplayName(agentId: string | undefined): string {
  if (!agentId) return 'AI 导演';
  return AGENT_DISPLAY_NAMES[agentId] ?? agentId;
}

/** 将粘贴板图片缩放至长边 ≤ 1600px 并编码为 PNG/JPEG base64，兼顾清晰度与传输速度。 */
async function encodePastedImage(file: File): Promise<{
  mimeType: 'image/png' | 'image/jpeg';
  data: string;
  previewUrl: string;
}> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === 'string'
        ? resolve(reader.result)
        : reject(new Error('读取图片失败'));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('无法解码粘贴的图片'));
    el.src = dataUrl;
  });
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
  return {
    mimeType,
    data: outUrl.slice(outUrl.indexOf(',') + 1),
    previewUrl: outUrl,
  };
}

function reviewScope({ view, session }: WorkbenchSnapshot) {
  if (view.status !== 'empty')
    return JSON.stringify([
      view.workDirectory,
      view.work.metadata.id,
      session.activeConversationId,
    ]);
}

// send 返回 false 既可能是拒收，也可能是入库后回合报错。直接查宿主，避免快照推送尚未渲染。
async function promptWasRejected(before: WorkbenchSnapshot, voiceDraft: boolean) {
  const latest = await window.linetest.getSnapshot().catch(() => undefined);
  if (!latest || workKey(latest.view) !== workKey(before.view)) return false;
  const { activeConversationId, messages } = before.session;
  // 首次连接失败也可能因系统提示而创建会话。
  if (
    (voiceDraft || activeConversationId) &&
    latest.session.activeConversationId !== activeConversationId
  )
    return false;
  return (
    latest.session.messages.findLast((m) => m.role === 'user')?.id ===
    messages.findLast((m) => m.role === 'user')?.id
  );
}

function modificationCards(messages: WorkbenchSnapshot['session']['messages']): Card[] {
  return messages.flatMap(({ items }) =>
    items.flatMap((item) => (item.kind === 'modification' ? [item.card] : [])),
  );
}

const CONNECTION_LABELS = {
  disconnected: '未连接',
  connecting: '连接中',
  ready: '已连接',
  failed: '连接失败',
};

interface Props {
  composer?: ReturnType<typeof useDirectorComposer>;
  snapshot: WorkbenchSnapshot;
  send: Send;
  clip?: ClipView | undefined;
  selection: CanvasSelectionContext | undefined;
  clearSelection: () => void;
  capturing?: boolean;
  pauseForVoice?: () => boolean;
  frame: number;
}

function CopyMessageButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      size="xs"
      className={cards.copyBtn}
      aria-label="复制回复内容"
      title="复制"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => setCopied(true));
      }}
    >
      <Icon icon={copied ? Tick02Icon : Copy01Icon} size={12} />
      {copied ? '已复制' : '复制'}
    </Button>
  );
}

/** 参考 T3 Code 聊天面板布局：极简顶栏、无噪点消息流、底部圆角悬浮输入卡与内嵌通道/发送区。 */
function ConversationPanel({
  composer,
  snapshot,
  send,
  selection,
  clearSelection,
  frame,
  capturing = false,
  pauseForVoice,
}: Props) {
  const [draft, setDraft] = useState(''),
    [sending, setSending] = useState(false);
  const submittingRef = useRef(false);
  const [batchAccepting, setBatchAccepting] = useState(false);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const permissionButton = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null),
    timelineRef = useRef<HTMLDivElement>(null),
    follow = useRef(true),
    lastScrollTop = useRef(0),
    programmaticScroll = useRef(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyMenuRef = useRef<HTMLDivElement>(null);
  const [plusOpen, setPlusOpen] = useState(false);
  const plusWrapRef = useRef<HTMLDivElement>(null);
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>([]);
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
  const [convertingAttId, setConvertingAttId] = useState<string | null>(null);
  const [composerNotice, setComposerNotice] = useState<string | null>(null);
  const [commandTrigger, setCommandTrigger] = useState<ComposerCommandTrigger | null>(null);
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const dragDepthRef = useRef(0);
  const {
      connection,
      messages,
      configOptions,
      prompting,
      conversations = [],
      activeConversationId,
    } = snapshot.session,
    view = snapshot.view;
  const availableSkills = useMemo(
    () => snapshot.skillsState?.availableSkills ?? [],
    [snapshot.skillsState?.availableSkills],
  );
  const authorizedFolders = snapshot.authorizedFolders ?? [];
  const selectedSkillItems = useMemo(
    () =>
      selectedSkillIds
        .map((id) => availableSkills.find((s) => s.id === id))
        .filter((s): s is DirectorSkillSummary => Boolean(s)),
    [selectedSkillIds, availableSkills],
  );
  const filteredSkills = useMemo(
    () =>
      commandTrigger?.mode === 'skill' ? filterSkills(availableSkills, commandTrigger.query) : [],
    [availableSkills, commandTrigger],
  );
  const filteredMentions = useMemo(
    () =>
      commandTrigger?.mode === 'mention' ? buildMentionOptions(view, commandTrigger.query) : [],
    [view, commandTrigger],
  );
  const paletteLength =
    commandTrigger?.mode === 'skill'
      ? filteredSkills.length
      : commandTrigger?.mode === 'mention'
        ? filteredMentions.length
        : 0;
  const currentReviewScope = reviewScope(snapshot);

  useEffect(() => {
    if (!plusOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (plusWrapRef.current && !plusWrapRef.current.contains(event.target as Node)) {
        setPlusOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPlusOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [plusOpen]);

  useEffect(() => {
    if (!composerNotice) return;
    const timer = window.setTimeout(() => setComposerNotice(null), 3600);
    return () => window.clearTimeout(timer);
  }, [composerNotice]);

  // 输入框随字数平滑自适应高度（44px–160px）
  useEffect(() => {
    const el = composerInput.current;
    if (!el?.style) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(160, Math.max(44, el.scrollHeight))}px`;
  }, [draft]);

  useEffect(() => {
    if (!historyOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (historyMenuRef.current && !historyMenuRef.current.contains(event.target as Node)) {
        setHistoryOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setHistoryOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [historyOpen]);
  const busy = sending || prompting;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const blocks = useMemo(() => groupTimelineBlocks(messages, busy, view), [messages, busy, view]);
  const latestTurn = blocks.findLast((block) => block.kind !== 'system');
  const tailHasLiveWork =
    busy && latestTurn?.kind === 'agent_turn' && latestTurn.workEntries.length > 0;
  const allCards = useMemo(() => modificationCards(messages), [messages]);
  const plans = useMemo(() => groupPlans(allCards), [allCards]);
  const chains = useMemo(() => supersededChains(allCards), [allCards]);
  const pendingCards = useMemo(
    () =>
      allCards.filter(
        ({ status, undoBlockedReason }) => status === 'pending' && !undoBlockedReason,
      ),
    [allCards],
  );
  const pendingPermissions = useMemo(
    () =>
      messages.flatMap(({ items }) =>
        items.flatMap((item) =>
          item.kind === 'permission' && item.response.status === 'pending' ? [item] : [],
        ),
      ),
    [messages],
  );
  const firstPermission = pendingPermissions[0];
  const isEmptyWork = view.status !== 'empty' && isDirectorWorkEmpty(view.work);
  const state =
    busy && connection.status === 'ready' ? '生成中' : CONNECTION_LABELS[connection.status];
  const headerAgentId =
    (connection.status === 'ready' ? connection.agentId : undefined) ??
    snapshot.preferredAgent?.id ??
    snapshot.detectedAgents?.[0]?.id;
  const headerAgentName = agentDisplayName(headerAgentId);
  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = list.current;
    if (!el) return;
    follow.current = true;
    setShowScrollBottom(false);
    programmaticScroll.current = true;
    const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
    if (behavior === 'smooth' && typeof el.scrollTo === 'function') {
      el.scrollTo({ top: maxTop, behavior: 'smooth' });
    } else {
      el.scrollTop = maxTop;
    }
    lastScrollTop.current = el.scrollTop;
    window.requestAnimationFrame(() => {
      programmaticScroll.current = false;
    });
  }, []);

  // 流式输出和消息追加时同步锁底；避免因高度突增被 onScroll 误判为用户上滑。
  const useSyncEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
  useSyncEffect(() => {
    const el = list.current;
    if (!el) return;
    if (follow.current) {
      programmaticScroll.current = true;
      el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
      lastScrollTop.current = el.scrollTop;
      setShowScrollBottom(false);
      window.requestAnimationFrame(() => {
        programmaticScroll.current = false;
      });
    } else {
      const dist = el.scrollHeight - el.clientHeight - el.scrollTop;
      setShowScrollBottom(dist > 40);
    }
  }, [messages, busy]);

  // 仅在流式生成期间监听内容高度变化并自动锁底；空闲浏览时展开折叠项不强行拉底，确保面板自然向下展开。
  useEffect(() => {
    const el = list.current;
    const content = timelineRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (follow.current && busyRef.current) {
        programmaticScroll.current = true;
        el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
        lastScrollTop.current = el.scrollTop;
        setShowScrollBottom(false);
        window.requestAnimationFrame(() => {
          programmaticScroll.current = false;
        });
      } else {
        setShowScrollBottom(el.scrollHeight - el.clientHeight - el.scrollTop > 40);
      }
    });
    observer.observe(el);
    if (content) observer.observe(content);
    return () => observer.disconnect();
  }, [messages.length]);

  const builtin = headerAgentId === 'builtin';
  const missingKey = builtin && !snapshot.builtinDirector?.apiKeyConfigured;
  const needsDisclosure = builtin && !snapshot.builtinDisclosureAccepted;
  const focusRequest = composer?.focusRequest ?? 0;
  const focused = useRef(0);
  useLayoutEffect(() => {
    if (focusRequest !== focused.current) {
      const text = composer?.takeSuggestions();
      if (text) setDraft((current) => (current.trim() ? current + '\n' + text : text));
      composerInput.current?.focus();
      focused.current = focusRequest;
    }
  }, [focusRequest, composer]);
  const showSuggestions = view.status === 'base' && !busy && !pendingCards.length;
  const [voiceNote, setVoiceNote] = useState<VoiceNoteTarget>();
  const workId = view.status === 'empty' ? undefined : view.work.metadata.id;
  const hasVoiceDraft = useRef(false);
  useLayoutEffect(
    () => () => {
      // 切换时清理同一轮的语音文字与位置、技能与临时附件，纯手打草稿仍按原有逻辑保留。
      if (hasVoiceDraft.current) setDraft('');
      hasVoiceDraft.current = false;
      setVoiceNote(undefined);
      setSelectedSkillIds([]);
      setAttachments([]);
      setCommandTrigger(null);
      setPlusOpen(false);
    },
    [workId, activeConversationId],
  );
  const voice = useVoiceInput(
    workId,
    activeConversationId,
    snapshot.speechRecognition,
    () => {
      if (!workId) return;
      const playing = pauseForVoice?.();
      const scope = {
        workId,
        conversationId: activeConversationId,
        ...(view.status === 'preview' && { previewId: view.cardId ?? view.planId }),
      };
      if (selection?.region)
        return { ...scope, frameIndex: selection.frameIndex, region: selection.region };
      const selected = composer?.references.find(
        (ref) => ref.kind === 'range' && composer.selectedKeys.has(promptReferenceKey(ref)),
      );
      if (selected?.kind === 'range') return { ...scope, range: selected.range };
      if (playing) return { ...scope, frameIndex: frame };
    },
    (text, target) => {
      hasVoiceDraft.current = true;
      setDraft((current) => (current.trim() ? current + '\n' + text : text));
      if (target) setVoiceNote(target);
      composerInput.current?.focus();
    },
  );
  const previewOnly =
    voiceNote &&
    view.status === 'preview' &&
    voiceNote.previewId === (view.cardId ?? view.planId) &&
    view.baseDurationTicks !== undefined &&
    ('range' in voiceNote
      ? voiceNote.range.endTick > view.baseDurationTicks
      : frameTick(voiceNote.frameIndex, view.work.fps) >= view.baseDurationTicks);
  const tooMany = (composer?.references.length ?? 0) + (voiceNote ? 1 : 0) > MAX_PROMPT_REFERENCES;
  const workPlaceholder = busy
    ? '导演在工作，可以先写下一句…'
    : '描述想做的视频，输入 / 选技能，@ 引用，或拖入素材…';
  const hasDraftPayload = Boolean(
    draft.trim() || attachments.length > 0 || selectedSkillIds.length > 0,
  );
  const canSend =
    !tooMany &&
    !voice.busy &&
    !missingKey &&
    !needsDisclosure &&
    !busy &&
    !capturing &&
    hasDraftPayload &&
    view.status !== 'empty';
  const canReconnect =
    view.status !== 'empty' &&
    !busy &&
    (connection.status === 'failed' || connection.status === 'disconnected');
  const openExternalLink = useCallback(
    (url: string) => {
      void send({ type: 'open_external_url', url });
    },
    [send],
  );
  const reconnectAgent = useCallback(() => {
    void send({ type: 'reset_session', clearHistory: false });
  }, [send]);

  const intakeFiles = useCallback(
    async (input?: { paths?: string[]; mode?: 'files' | 'folder' }) => {
      if (view.status === 'empty' || !window.linetest.intakeComposerFiles) return;
      setPlusOpen(false);
      try {
        const res = await window.linetest.intakeComposerFiles(input);
        for (const asset of res.assets) {
          composer?.api.addReference({
            kind: 'asset',
            assetId: asset.assetId,
            label: asset.label,
          });
        }
        if (res.documents.length > 0) {
          setAttachments((prev) => {
            const next = [...prev];
            for (const doc of res.documents) {
              if (next.length >= MAX_PROMPT_ATTACHMENTS) break;
              next.push({
                id: `doc:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`,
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
        if (notes.length > 0) setComposerNotice(notes.join(' · '));
        composerInput.current?.focus();
      } catch (err) {
        setComposerNotice(userError(err, '添加文件失败，请重试。'));
      }
    },
    [view.status, composer],
  );

  const handleSelectSkill = useCallback(
    (skill: DirectorSkillSummary) => {
      setSelectedSkillIds((prev) => {
        if (prev.includes(skill.id)) return prev.filter((id) => id !== skill.id);
        if (prev.length >= MAX_PROMPT_SKILLS) {
          setComposerNotice(`单轮最多指定 ${MAX_PROMPT_SKILLS} 个技能`);
          return prev;
        }
        return [...prev, skill.id];
      });
      if (commandTrigger) {
        const before = draft.slice(0, commandTrigger.start);
        const after = draft.slice(commandTrigger.end);
        const nextDraft = (before + after).replace(/^\s+/, '');
        setDraft(nextDraft);
        setCommandTrigger(null);
      }
      composerInput.current?.focus();
    },
    [commandTrigger, draft],
  );

  const handleSelectMention = useCallback(
    (mention: MentionOption) => {
      composer?.api.addReference(mention.ref);
      if (commandTrigger) {
        const before = draft.slice(0, commandTrigger.start);
        const after = draft.slice(commandTrigger.end);
        setDraft((before + after).replace(/^\s+/, ''));
        setCommandTrigger(null);
      }
      composerInput.current?.focus();
    },
    [composer, commandTrigger, draft],
  );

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
        composer?.api.addReference({
          kind: 'asset',
          assetId: saved.assetId,
          label: saved.label,
        });
        setComposerNotice(`已转存为图片素材「${saved.label}」`);
      } catch (err) {
        setComposerNotice(userError(err, '转存为素材失败，请重试。'));
      } finally {
        setConvertingAttId(null);
      }
    },
    [composer],
  );

  const openTriggerFromPlus = useCallback(
    (mode: 'skill' | 'mention') => {
      setPlusOpen(false);
      const symbol = mode === 'skill' ? '/' : '@';
      const next = draft && !/\s$/.test(draft) ? `${draft} ${symbol}` : `${draft}${symbol}`;
      setDraft(next);
      setCommandTrigger({ mode, query: '', start: next.length - 1, end: next.length });
      setPaletteIndex(0);
      window.requestAnimationFrame(() => {
        const el = composerInput.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(next.length, next.length);
      });
    },
    [draft],
  );

  async function submitPrompt(
    rawText: string,
    source: 'draft' | 'shortcut',
    assets?: PromptReference[],
  ) {
    const fromDraft = source === 'draft';
    const trimmed = formatDirectorPrompt(rawText);
    const draftSkills = fromDraft ? selectedSkillIds : [];
    const draftAttachments = fromDraft ? attachments : [];
    const fallbackText =
      !trimmed && fromDraft && (draftAttachments.length > 0 || draftSkills.length > 0)
        ? draftAttachments.length > 0
          ? '请参考附带内容继续处理。'
          : '请按所选技能开始制作。'
        : '';
    const text = trimmed || fallbackText;
    if (
      (fromDraft && tooMany) ||
      voice.busy ||
      missingKey ||
      needsDisclosure ||
      !text ||
      submittingRef.current ||
      busy ||
      capturing ||
      view.status === 'empty'
    )
      return;
    // 两次触发可能发生在同一次渲染提交前，直接在发 IPC 前关闭闸门。
    submittingRef.current = true;
    const ctx = fromDraft ? selection : undefined;
    const voiceDraft = hasVoiceDraft.current;
    const wireAttachments: PromptAttachment[] = draftAttachments.map((att) =>
      att.kind === 'image'
        ? { kind: 'image', name: att.name, mimeType: att.mimeType, data: att.data }
        : {
            kind: 'document',
            name: att.name,
            text: att.text,
            ...(att.bytes !== undefined ? { bytes: att.bytes } : {}),
          },
    );
    setSending(true);
    scrollToBottom('auto');
    try {
      const references = fromDraft ? composer?.references : assets;
      if (fromDraft) {
        hasVoiceDraft.current = false;
        setDraft('');
        setVoiceNote(undefined);
        setSelectedSkillIds([]);
        setAttachments([]);
        setCommandTrigger(null);
        setPlusOpen(false);
        voice.cancel();
        composer?.sent();
        if (ctx) clearSelection();
      }
      const sent = await send({
        type: 'send_prompt',
        text,
        ...(ctx ? { selection: ctx } : {}),
        ...(fromDraft &&
          voiceNote && { voiceNote: previewOnly ? { ...voiceNote, direct: true } : voiceNote }),
        ...(references?.length ? { references } : {}),
        ...(draftSkills.length ? { skills: draftSkills } : {}),
        ...(wireAttachments.length ? { attachments: wireAttachments } : {}),
      });
      if (!sent && fromDraft && (await promptWasRejected(snapshot, voiceDraft))) {
        if (!composerInput.current?.value) hasVoiceDraft.current = voiceDraft;
        setDraft((current) => current || rawText);
        if (draftSkills.length) setSelectedSkillIds(draftSkills);
        if (draftAttachments.length) setAttachments(draftAttachments);
        if (voiceNote && !composerInput.current?.value) setVoiceNote(voiceNote);
      }
    } finally {
      submittingRef.current = false;
      setSending(false);
    }
  }

  return (
    <aside
      id="agent-sidebar"
      className={s.agent}
      aria-label="AI 导演"
      onDragEnter={(e) => {
        if (view.status === 'empty') return;
        if (!e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setDragOver(true);
      }}
      onDragOver={(e) => {
        if (view.status === 'empty') return;
        if (!e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={(e) => {
        if (!dragOver) return;
        e.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDragOver(false);
      }}
      onDrop={(e) => {
        dragDepthRef.current = 0;
        setDragOver(false);
        if (view.status === 'empty') return;
        const files = Array.from(e.dataTransfer?.files ?? []);
        if (files.length === 0) return;
        e.preventDefault();
        const paths = files
          .map((file) => window.linetest.getPathForFile?.(file) ?? '')
          .filter(Boolean);
        if (paths.length > 0) {
          void intakeFiles({ paths });
        }
      }}
    >
      {dragOver && <ComposerDropOverlay />}
      <header className={s.header}>
        <div className={s.headerTitle}>
          {headerAgentId ? (
            <ProviderGlyph id={headerAgentId} size={14} />
          ) : (
            <Icon icon={AiChat02Icon} size={15} />
          )}
          <h2 title={headerAgentName}>{headerAgentName}</h2>
          <span
            className={s.connection}
            role="status"
            aria-label={state}
            title={state}
            data-status={busy && connection.status === 'ready' ? 'connecting' : connection.status}
          />
        </div>
        <div className={s.headerMeta} ref={historyMenuRef}>
          {view.status !== 'empty' && conversations.length > 0 && (
            <Button
              iconOnly
              className={s.resetBtn}
              aria-label="历史会话"
              aria-expanded={historyOpen}
              title={`历史会话（${conversations.length}）`}
              disabled={busy}
              onClick={() => setHistoryOpen((v) => !v)}
            >
              <Icon icon={Clock01Icon} size={13} />
            </Button>
          )}
          {view.status !== 'empty' &&
            !busy &&
            (messages.length > 0 || conversations.length > 0) && (
              <Button
                iconOnly
                className={s.resetBtn}
                aria-label="新对话"
                title="新建对话（保留历史会话）"
                onClick={() => {
                  setHistoryOpen(false);
                  void send({ type: 'create_conversation' });
                }}
              >
                <Icon icon={PlusSignIcon} size={13} />
              </Button>
            )}
          {canReconnect ? (
            <Button
              size="xs"
              variant="subtle"
              className={s.statusAction}
              aria-label={`${state}，点击重新连接`}
              title="点击重新连接 AI 导演"
              onClick={reconnectAgent}
            >
              {state} · 重连
            </Button>
          ) : (
            (busy || connection.status === 'connecting') && (
              <span className={s.statusLabel}>{state}</span>
            )
          )}
          {historyOpen && (
            <div className={s.historyPopover} role="dialog" aria-label="会话列表">
              <div className={s.historyHead}>
                <span>会话管理（{conversations.length}）</span>
                <Button
                  size="xs"
                  variant="ghost"
                  className={s.historyNewBtn}
                  onClick={() => {
                    setHistoryOpen(false);
                    void send({ type: 'create_conversation' });
                  }}
                >
                  <Icon icon={PlusSignIcon} size={11} />
                  新建
                </Button>
              </div>
              <div className={s.historyList}>
                {conversations.map((conv) => {
                  const active = conv.id === activeConversationId;
                  const time = formatClockTime(conv.updatedAt);
                  const meta = [
                    conv.messageCount > 0 ? `${conv.messageCount} 条` : '空对话',
                    conv.agentId ? agentDisplayName(conv.agentId) : undefined,
                    time,
                  ]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <div key={conv.id} className={s.historyRow} data-active={active || undefined}>
                      <Button
                        variant="ghost"
                        className={s.historySelectBtn}
                        aria-current={active ? 'true' : undefined}
                        onClick={() => {
                          setHistoryOpen(false);
                          if (!active) {
                            void send({ type: 'select_conversation', conversationId: conv.id });
                          }
                        }}
                      >
                        <span className={s.historyItemTitle}>{conv.title}</span>
                        <span className={s.historyItemMeta}>{meta}</span>
                      </Button>
                      {active && (
                        <span className={s.historyCheck} aria-hidden="true">
                          <Icon icon={Tick02Icon} size={12} />
                        </span>
                      )}
                      <Button
                        iconOnly
                        variant="ghost"
                        className={s.historyDeleteBtn}
                        aria-label={`删除会话 ${conv.title}`}
                        title="删除会话"
                        onClick={() =>
                          void send({ type: 'delete_conversation', conversationId: conv.id })
                        }
                      >
                        <Icon icon={Delete02Icon} size={12} />
                      </Button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </header>

      <div className={s.messagesStage}>
        <div
          ref={list}
          className={s.messages}
          onWheel={(e) => {
            if (e.deltaY < 0) {
              follow.current = false;
              const el = e.currentTarget;
              setShowScrollBottom(el.scrollHeight - el.clientHeight - el.scrollTop > 40);
            }
          }}
          onScroll={(e) => {
            const el = e.currentTarget;
            const currentTop = el.scrollTop;
            const distFromBottom = el.scrollHeight - el.clientHeight - currentTop;
            if (!programmaticScroll.current) {
              if (distFromBottom <= 32) {
                follow.current = true;
                setShowScrollBottom(false);
              } else if (currentTop < lastScrollTop.current - 2) {
                follow.current = false;
                setShowScrollBottom(distFromBottom > 40);
              } else if (!follow.current) {
                setShowScrollBottom(distFromBottom > 40);
              }
            }
            lastScrollTop.current = currentTop;
          }}
        >
          {!messages.length && !busy && !isEmptyWork && (
            <div className={s.emptyHero}>
              <span className={s.emptyMark} aria-hidden="true">
                <Icon icon={AiChat02Icon} size={22} />
              </span>
              <h3>开始对话</h3>
              <p>
                {view.status === 'empty'
                  ? '打开或新建作品后即可对话。'
                  : '告诉我你想调整的画面、配音、字幕或节奏。'}
              </p>
            </div>
          )}
          {(messages.length > 0 || busy) && (
            <div ref={timelineRef} className={s.timeline}>
              {blocks.map((block) => {
                if (block.kind === 'user') {
                  const userText = displayDirectorPrompt(block.text);
                  return (
                    <section key={block.id} className={cards.message} data-role="user">
                      <div className={cards.messageBody}>
                        <div className={cards.userBubble}>
                          <UserMessageTags skills={block.skills} attachments={block.attachments} />
                          <ReferenceChips references={block.references} />
                          <ChatMarkdown
                            text={userText}
                            variant="bubble"
                            onOpenLink={openExternalLink}
                          />
                        </div>
                      </div>
                      <div className={cards.userFoot}>
                        <CopyMessageButton text={userText} />
                        {view.status !== 'empty' && !busy && (
                          <Button
                            size="xs"
                            className={cards.copyBtn}
                            aria-label="填入输入框编辑重发"
                            title="填入输入框继续编辑"
                            onClick={() => {
                              hasVoiceDraft.current = false;
                              setDraft(userText);
                              setVoiceNote(undefined);
                              composerInput.current?.focus();
                            }}
                          >
                            <Icon icon={Edit02Icon} size={12} />
                            编辑重发
                          </Button>
                        )}
                      </div>
                    </section>
                  );
                }
                if (block.kind === 'system') {
                  return (
                    <section key={block.id} className={cards.message} data-role="system">
                      <div className={cards.messageBody}>
                        <p className={cards.messageText}>{block.text}</p>
                      </div>
                    </section>
                  );
                }
                const copyText = block.finalText.trim();
                const hideAutoAccepted = snapshot.agentPermissionMode !== 'approval_required';
                // 按原创建顺序分段渲染：自动接受的修改卡默认静默不刷屏，只展示需要确认或人工审阅过的卡。
                const cardSections = buildTurnCardSections(
                  block.cards,
                  chains,
                  plans,
                  hideAutoAccepted,
                );
                return (
                  <section key={block.id} className={cards.message} data-role="agent">
                    <div className={cards.messageBody}>
                      <WorkLogGroup
                        turn={block}
                        onOpenLink={openExternalLink}
                        onToggleDisclosure={() => {
                          follow.current = false;
                        }}
                      />
                      {copyText && (
                        <ChatMarkdown
                          text={block.finalText}
                          variant="prose"
                          onOpenLink={openExternalLink}
                        />
                      )}
                      {cardSections.map((section) =>
                        section.kind === 'whole_plan' ? (
                          <PlanCardView
                            key={section.key}
                            cards={section.cards}
                            send={send}
                            view={view}
                            batchAccepting={batchAccepting}
                          />
                        ) : section.kind === 'settled_group' ? (
                          <SettledModificationsGroup
                            key={section.key}
                            cards={section.cards}
                            send={send}
                            view={view}
                          />
                        ) : (
                          <ChatItemView
                            key={section.key}
                            item={section.item}
                            focusPermission={() => permissionButton.current?.focus()}
                            assets={view.status === 'empty' ? [] : view.work.assets}
                            role="agent"
                            previewId={view.status === 'preview' ? view.cardId : undefined}
                            view={view}
                            batchAccepting={batchAccepting}
                            send={send}
                          />
                        ),
                      )}
                    </div>
                    {copyText && block.status !== 'running' && (
                      <div className={cards.assistantFoot}>
                        <CopyMessageButton text={copyText} />
                      </div>
                    )}
                  </section>
                );
              })}
              {busy && !tailHasLiveWork && (
                <div className={s.workingRow} role="status">
                  <span className={s.workingDot} aria-hidden="true" />
                  <span>{connection.status === 'ready' ? '正在构思…' : '正在连接 AI 导演…'}</span>
                </div>
              )}
            </div>
          )}
          {showSuggestions && isEmptyWork && !messages.length && (
            <DirectorStart
              startDraft={(text) => {
                hasVoiceDraft.current = false;
                setDraft(text);
                setVoiceNote(undefined);
                composerInput.current?.focus();
              }}
              submit={(prompt, references) => void submitPrompt(prompt, 'shortcut', references)}
              assets={view.work.assets}
              analysis={snapshot.assetAnalysis}
              capturing={capturing}
              disabled={capturing || missingKey || needsDisclosure}
            />
          )}
        </div>
        {showScrollBottom && (
          <Button
            size="xs"
            variant="subtle"
            className={s.scrollBottomBtn}
            aria-label="滚动到底部"
            onClick={() => scrollToBottom('smooth')}
          >
            <Icon icon={ArrowDown01Icon} size={12} />
            滚动到底部
          </Button>
        )}
      </div>

      <div className={s.composerDock}>
        {missingKey ? (
          <div className={s.errorBanner}>
            未配置模型 Key <Link to="/settings/agent">前往设置</Link>
          </div>
        ) : (
          needsDisclosure && (
            <section className={s.settingsCard} aria-label="首次使用 Linetest">
              <span>{BUILTIN_DISCLOSURE}</span>
              <Button onClick={() => void send({ type: 'accept_builtin_disclosure' })}>
                确认使用 Linetest
              </Button>
            </section>
          )
        )}
        {connection.status === 'failed' && (
          <div className={s.errorBanner} role="alert">
            <span>{userError(connection.message, '导演连接失败，请重试。')}</span>
            {canReconnect && (
              <Button size="xs" variant="subtle" onClick={reconnectAgent}>
                重试连接
              </Button>
            )}
          </div>
        )}

        {view.status !== 'empty' && (
          <ModificationReviewBar
            key={currentReviewScope}
            cards={pendingCards}
            send={send}
            accepting={batchAccepting}
            setAccepting={setBatchAccepting}
            readCardStatus={async (cardId) => {
              const latest = await window.linetest.getSnapshot();
              if (reviewScope(latest) === currentReviewScope)
                return modificationCards(latest.session.messages).find(
                  (card) => card.cardId === cardId,
                )?.status;
            }}
          />
        )}
        {firstPermission && (
          <PermissionDock
            key={firstPermission.requestId}
            item={firstPermission}
            remaining={pendingPermissions.length - 1}
            send={send}
            primaryRef={permissionButton}
          />
        )}
        <div className={s.composerShell}>
          {commandTrigger && (
            <ComposerCommandPalette
              mode={commandTrigger.mode}
              query={commandTrigger.query}
              skills={filteredSkills}
              selectedSkillIds={selectedSkillIds}
              mentions={filteredMentions}
              activeIndex={Math.min(paletteIndex, Math.max(0, paletteLength - 1))}
              onHoverIndex={setPaletteIndex}
              onSelectSkill={handleSelectSkill}
              onSelectMention={handleSelectMention}
            />
          )}
          <form
            className={s.composerCard}
            onSubmit={(e) => {
              e.preventDefault();
              void submitPrompt(draft, 'draft');
            }}
          >
            {selection && (
              <div className={s.attachmentStrip}>
                <div className={s.contextChip}>
                  {selection.image && (
                    <img
                      src={'data:' + selection.image.mimeType + ';base64,' + selection.image.data}
                      alt="画布选区截图"
                      className={s.contextThumb}
                    />
                  )}
                  <span className={s.contextLabel}>
                    画布选区 · F{selection.frameIndex ?? frame} · {selection.aspectRatio}
                  </span>
                  <Button
                    iconOnly
                    className={s.contextClose}
                    aria-label="移除画布上下文"
                    title="移除画布上下文"
                    onClick={() => {
                      if (voiceNote && 'region' in voiceNote) setVoiceNote(undefined);
                      clearSelection();
                    }}
                  >
                    <Icon icon={Cancel01Icon} size={11} />
                  </Button>
                </div>
              </div>
            )}

            <ComposerAttachmentStrip
              skills={selectedSkillItems}
              attachments={attachments}
              authorizedFolders={authorizedFolders}
              convertingId={convertingAttId}
              onRemoveSkill={(id) =>
                setSelectedSkillIds((prev) => prev.filter((item) => item !== id))
              }
              onRemoveAttachment={(id) =>
                setAttachments((prev) => prev.filter((item) => item.id !== id))
              }
              onConvertImageToAsset={(att) => void handleConvertImageToAsset(att)}
              onOpenFolderMenu={() => setPlusOpen(true)}
            />

            {composer && (
              <ReferenceChips
                references={composer.references}
                selectedKeys={composer.selectedKeys}
                remove={(key) => {
                  if (
                    voiceNote &&
                    'range' in voiceNote &&
                    key === promptReferenceKey({ kind: 'range', range: voiceNote.range })
                  )
                    setVoiceNote(undefined);
                  composer.remove(key);
                }}
              />
            )}
            {previewOnly ? (
              <span role="status">这段还在待审修改里，先接受修改再留言，或直接发给导演。</span>
            ) : (
              voiceNote &&
              view.status !== 'empty' && (
                <VoiceNoteChip
                  target={voiceNote}
                  fps={view.work.fps}
                  remove={() => setVoiceNote(undefined)}
                />
              )
            )}
            {composerNotice && (
              <span className={s.composerNotice} role="status">
                {composerNotice}
              </span>
            )}
            {tooMany && (
              <span role="alert">每次最多引用 {MAX_PROMPT_REFERENCES} 项，请移除多余引用。</span>
            )}
            <TextArea
              ref={composerInput}
              autoFocus={isEmptyWork}
              className={s.composerInput}
              aria-label="智能体指令"
              placeholder={view.status === 'empty' ? '打开或新建作品后即可提问…' : workPlaceholder}
              value={draft}
              disabled={view.status === 'empty'}
              onChange={(e) => {
                const value = e.target.value;
                const caret = e.target.selectionStart ?? value.length;
                setDraft(value);
                const trigger = detectCommandTrigger(value, caret);
                setCommandTrigger(trigger);
                setPaletteIndex(0);
                if (!value.trim()) {
                  hasVoiceDraft.current = false;
                  setVoiceNote(undefined);
                }
              }}
              onPaste={(e) => {
                if (view.status === 'empty') return;
                const items = Array.from(e.clipboardData?.items ?? []);
                const imageFiles = items
                  .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
                  .map((item) => item.getAsFile())
                  .filter((file): file is File => Boolean(file));
                if (imageFiles.length === 0) return;
                e.preventDefault();
                void (async () => {
                  for (const file of imageFiles) {
                    try {
                      const encoded = await encodePastedImage(file);
                      setAttachments((prev) => {
                        if (prev.length >= MAX_PROMPT_ATTACHMENTS) {
                          setComposerNotice(
                            `单轮最多附带 ${MAX_PROMPT_ATTACHMENTS} 个文件或参考图`,
                          );
                          return prev;
                        }
                        const ext = encoded.mimeType === 'image/jpeg' ? '.jpg' : '.png';
                        const name =
                          file.name && file.name !== 'image.png'
                            ? file.name
                            : `参考截图-${prev.filter((a) => a.kind === 'image').length + 1}${ext}`;
                        return [
                          ...prev,
                          {
                            id: `img:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`,
                            kind: 'image',
                            name,
                            mimeType: encoded.mimeType,
                            data: encoded.data,
                            previewUrl: encoded.previewUrl,
                          },
                        ];
                      });
                    } catch (err) {
                      setComposerNotice(userError(err, '无法读取粘贴的图片'));
                    }
                  }
                })();
              }}
              onKeyUp={(e) => {
                if (e.key === ' ') voice.release('keyboard');
              }}
              onBlur={() => {
                voice.release('keyboard', true);
                setCommandTrigger(null);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (commandTrigger && paletteLength > 0) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setPaletteIndex((i) => (i + 1) % paletteLength);
                    return;
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setPaletteIndex((i) => (i - 1 + paletteLength) % paletteLength);
                    return;
                  }
                  if (e.key === 'Enter' || e.key === 'Tab') {
                    e.preventDefault();
                    const clamped = Math.min(paletteIndex, paletteLength - 1);
                    if (commandTrigger.mode === 'skill') {
                      const picked = filteredSkills[clamped];
                      if (picked) handleSelectSkill(picked);
                    } else {
                      const picked = filteredMentions[clamped];
                      if (picked) handleSelectMention(picked);
                    }
                    return;
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setCommandTrigger(null);
                    return;
                  }
                }
                if (commandTrigger && e.key === 'Escape') {
                  e.preventDefault();
                  setCommandTrigger(null);
                  return;
                }
                if (!e.currentTarget.value && !capturing) voice.keyDown(e);
                if (
                  (e.key === 'Enter' && !e.shiftKey) ||
                  ((e.ctrlKey || e.metaKey) && e.key === 'Enter')
                ) {
                  e.preventDefault();
                  if (!busy) e.currentTarget.form?.requestSubmit();
                }
              }}
            />

            <VoiceStatus voice={voice} />
            <div className={s.composerFooter}>
              <div className={s.footerLeft} ref={plusWrapRef}>
                <Button
                  type="button"
                  iconOnly
                  variant="ghost"
                  className={s.plusBtn}
                  disabled={view.status === 'empty'}
                  aria-label="添加素材、文件夹或选择技能"
                  aria-expanded={plusOpen}
                  title="添加素材、文稿、授权文件夹或技能"
                  onClick={() => {
                    setCommandTrigger(null);
                    setPlusOpen((open) => !open);
                  }}
                >
                  <Icon icon={PlusSignIcon} size={14} />
                </Button>
                {plusOpen && (
                  <ComposerPlusMenu
                    authorizedFolders={authorizedFolders}
                    onPickFiles={() => void intakeFiles({ mode: 'files' })}
                    onPickFolder={() => void intakeFiles({ mode: 'folder' })}
                    onOpenSkills={() => openTriggerFromPlus('skill')}
                    onOpenMentions={() => openTriggerFromPlus('mention')}
                    onRemoveFolder={(folderId) => {
                      void send({ type: 'remove_authorized_folder', folderId });
                    }}
                  />
                )}
                <AgentPermissionPicker mode={snapshot.agentPermissionMode} send={send} />
              </div>
              <div className={s.footerActions}>
                <AgentModelPicker
                  preferred={snapshot.preferredAgent}
                  detected={snapshot.detectedAgents}
                  agentConfigs={snapshot.agentConfigs}
                  activeAgentId={connection.status === 'ready' ? connection.agentId : undefined}
                  connectionStatus={connection.status}
                  configOptions={configOptions}
                  send={send}
                />
                <VoiceButton voice={voice} disabled={!workId || capturing} />
                {busy ? (
                  <Button
                    type="button"
                    className={s.stopCircle}
                    aria-label="停止生成"
                    title="停止本轮生成"
                    onClick={() => void send({ type: 'cancel_prompt' })}
                  >
                    <span className={s.stopSquare} aria-hidden="true" />
                  </Button>
                ) : (
                  <Button
                    type="submit"
                    className={s.sendCircle}
                    aria-label={previewOnly ? '直接发给导演' : '发送'}
                    title={previewOnly ? '直接发给导演，不添加批注' : '发送 (Enter)'}
                    disabled={!canSend}
                  >
                    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                      <path
                        d="M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </Button>
                )}
              </div>
            </div>
          </form>
        </div>
      </div>
    </aside>
  );
}

/** 设置页展示精简 C 端 AI 导演面板，工作台侧栏展示完整对话流。 */
export function AgentPanel(
  props: Props | { mode: 'settings'; snapshot: WorkbenchSnapshot; send: Send },
) {
  if (!('mode' in props)) return <ConversationPanel {...props} />;
  return <AgentSettingsView snapshot={props.snapshot} send={props.send} />;
}

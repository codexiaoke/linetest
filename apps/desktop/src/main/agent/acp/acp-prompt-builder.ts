import type { ClientConnection, ContentBlock } from '@agentclientprotocol/sdk';
import {
  IMAGE_INPUT_NOTICE,
  type AgentPermissionMode,
  type ChatAttachmentTag,
  type ChatSkillTag,
  type PromptAttachment,
  type PromptReference,
} from '@linetest/contracts';
import { redactBuiltinText } from '../builtin/builtin-director-redaction.js';
import { resolveTurnReferences } from '../session/prompt-references.js';
import { builtInDirectorSkills } from '../session/skills-loader.js';
import type { AcpHostOptions, AcpPromptOptions } from './acp-stream-utils.js';

const ALLOWED_BUILTIN_SLASH_COMMANDS = new Set([
  'compact',
  'autocompact',
  'session',
  'steering',
  'follow-up',
  'name',
]);

/** 内置导演发送前校验配置、数据说明与受限斜杠命令，并对正文做密钥脱敏。 */
export function prepareBuiltinPromptText(host: AcpHostOptions, text: string): string {
  if (host.preferredAgent?.id !== 'builtin') return text;
  if (!host.builtinDirector?.apiKey) {
    throw new Error('未配置模型 Key，请前往「设置 → AI 导演」');
  }
  if (!host.builtinDisclosureAccepted?.()) {
    throw new Error('请先确认内置导演的数据发送说明');
  }
  const command = /^\s*\/([\w:-]+)(?:\s|$)/u.exec(text)?.[1];
  if (command && !ALLOWED_BUILTIN_SLASH_COMMANDS.has(command)) {
    throw new Error('内置导演不支持此斜杠命令，请直接描述剪辑需求');
  }
  return redactBuiltinText(text, host.builtinDirector.apiKey);
}

function appendGuideAndModeHints(
  host: AcpHostOptions,
  prompt: ContentBlock[],
  state: { primedGuide: boolean; lastInformedPermissionMode?: AgentPermissionMode | undefined },
): AgentPermissionMode {
  const mode = host.permissionMode?.() ?? 'approval_required';
  const skillsLoader = host.skills ?? builtInDirectorSkills();
  if (!state.primedGuide && host.preferredAgent?.id !== 'builtin') {
    // 新会话首轮附带精简的 Linetest 导演操作引导，后续轮次不再重复发送；聊天记录仅保留用户原文。
    prompt.push({ type: 'text', text: skillsLoader.prompt('first-turn') });
  }
  if (mode !== state.lastInformedPermissionMode) {
    const modeHint = skillsLoader.prompt(
      mode === 'approval_required' ? 'permission-approval' : 'permission-auto',
    );
    prompt.push({ type: 'text', text: modeHint });
  }
  return mode;
}

function appendSelectionBlocks(
  prompt: ContentBlock[],
  selection: AcpPromptOptions['selection'],
  canReceiveImages: boolean,
) {
  if (!selection) return;
  const { image, ...context } = selection;
  prompt.push({ type: 'text', text: JSON.stringify(context) });
  if (!image) return;
  if (canReceiveImages) prompt.push({ type: 'image', ...image });
  else prompt.push({ type: 'text', text: IMAGE_INPUT_NOTICE });
}

function resolveSingleSkill(
  rawId: string,
  loader: ReturnType<typeof builtInDirectorSkills> | NonNullable<AcpHostOptions['skills']>,
  available: readonly { id: string; label: string }[],
): { tag: ChatSkillTag; acpToken?: string; block?: string } | undefined {
  if (rawId.startsWith('acp:')) {
    const cmdName = rawId.slice(4).trim();
    if (!cmdName) return undefined;
    const acpToken = cmdName.startsWith('$') || cmdName.startsWith('/') ? cmdName : `/${cmdName}`;
    const prettyLabel = cmdName.replace(/^\$(?:app-[0-9a-f]{16,}:)?/i, '');
    return { tag: { id: rawId, label: prettyLabel }, acpToken };
  }
  try {
    const content = loader.readSkill?.(rawId);
    if (!content) return undefined;
    const label = available.find((item) => item.id === rawId)?.label ?? rawId;
    const capped =
      content.length > 6000
        ? content.slice(0, 6000) + '\n（已截断，完整细则可调 read_skill）'
        : content;
    return { tag: { id: rawId, label }, block: `### 技能：${label}（${rawId}）\n${capped}` };
  } catch {
    // 未知技能静默忽略
    return undefined;
  }
}

function collectSelectedSkills(
  skills: readonly string[],
  loader: ReturnType<typeof builtInDirectorSkills> | NonNullable<AcpHostOptions['skills']>,
) {
  const available = loader.getState?.().availableSkills ?? [];
  const seen = new Set<string>();
  const skillTags: ChatSkillTag[] = [];
  const acpInvocations: string[] = [];
  const blocks: string[] = [];
  for (const rawId of skills) {
    if (seen.has(rawId)) continue;
    seen.add(rawId);
    const resolved = resolveSingleSkill(rawId, loader, available);
    if (!resolved) continue;
    skillTags.push(resolved.tag);
    if (resolved.acpToken) acpInvocations.push(resolved.acpToken);
    if (resolved.block) blocks.push(resolved.block);
  }
  return { skillTags, acpInvocations, blocks };
}

function appendSkillBlocks(
  host: AcpHostOptions,
  prompt: ContentBlock[],
  skills: readonly string[] | undefined,
  builtinKey: string | undefined,
): ChatSkillTag[] {
  if (!skills?.length) return [];
  const hostSkills = host.skills;
  const loader =
    hostSkills?.readSkill && hostSkills?.getState ? hostSkills : builtInDirectorSkills();
  const { skillTags, acpInvocations, blocks } = collectSelectedSkills(skills, loader);
  if (acpInvocations.length > 0 && prompt[0]?.type === 'text') {
    prompt[0] = { type: 'text', text: `${acpInvocations.join(' ')} ${prompt[0].text}` };
  }
  if (blocks.length > 0) {
    prompt.push({
      type: 'text',
      text: redactBuiltinText(
        '【用户指定技能】本轮请优先遵循以下技能规范：\n\n' + blocks.join('\n\n'),
        builtinKey,
      ),
    });
  }
  return skillTags;
}

function appendAttachmentBlocks(
  prompt: ContentBlock[],
  attachments: readonly PromptAttachment[] | undefined,
  canReceiveImages: boolean,
  builtinKey: string | undefined,
): ChatAttachmentTag[] {
  if (!attachments?.length) return [];
  const attachmentTags: ChatAttachmentTag[] = [];
  let warnedNoVision = false;
  for (const att of attachments) {
    if (att.kind === 'image') {
      attachmentTags.push({ kind: 'image', name: att.name });
      prompt.push({
        type: 'text',
        text: `【视觉参考图：${att.name}】以下图片仅作为视觉/风格/构图参考，不是时间轴素材。`,
      });
      if (canReceiveImages) {
        prompt.push({ type: 'image', mimeType: att.mimeType, data: att.data });
      } else if (!warnedNoVision) {
        warnedNoVision = true;
        prompt.push({ type: 'text', text: IMAGE_INPUT_NOTICE });
      }
      continue;
    }
    attachmentTags.push({
      kind: 'document',
      name: att.name,
      ...(att.bytes !== undefined ? { bytes: att.bytes } : {}),
    });
    prompt.push({
      type: 'text',
      text: redactBuiltinText(`【参考文稿：${att.name}】\n${att.text}`, builtinKey),
    });
  }
  return attachmentTags;
}

export interface BuildTurnPromptInput {
  readonly host: AcpHostOptions;
  readonly text: string;
  readonly options: AcpPromptOptions;
  readonly canReceiveImages: boolean;
  readonly builtinKey: string | undefined;
  readonly primedGuide: boolean;
  readonly lastInformedPermissionMode?: AgentPermissionMode | undefined;
}

export interface BuiltTurnPrompt {
  readonly prompt: ContentBlock[];
  readonly references?: PromptReference[] | undefined;
  readonly skillTags: ChatSkillTag[];
  readonly attachmentTags: ChatAttachmentTag[];
  readonly permissionMode: AgentPermissionMode;
}

/** 组装单轮发送给 ACP 智能体的完整多模态提示块，同时产出聊天记录所需标签与脱敏引用。 */
export function buildTurnPrompt(input: BuildTurnPromptInput): BuiltTurnPrompt {
  const { host, text, options, canReceiveImages, builtinKey } = input;
  const prompt: ContentBlock[] = [{ type: 'text', text }];
  const permissionMode = appendGuideAndModeHints(host, prompt, {
    primedGuide: input.primedGuide,
    lastInformedPermissionMode: input.lastInformedPermissionMode,
  });
  appendSelectionBlocks(prompt, options.selection, canReceiveImages);

  const resolved =
    options.references?.length || options.voiceNote
      ? resolveTurnReferences(
          { ...host.referenceSource(), redactionKey: builtinKey },
          options.references ?? [],
          text,
          options.voiceNote,
        )
      : undefined;
  if (resolved?.text) prompt.push({ type: 'text', text: resolved.text });

  const skillTags = appendSkillBlocks(host, prompt, options.skills, builtinKey);
  const attachmentTags = appendAttachmentBlocks(
    prompt,
    options.attachments,
    canReceiveImages,
    builtinKey,
  );
  return {
    prompt,
    references: resolved?.references,
    skillTags,
    attachmentTags,
    permissionMode,
  };
}

function buildTurnStartMeta(built: BuiltTurnPrompt) {
  if (!built.skillTags.length && !built.attachmentTags.length) return undefined;
  return {
    ...(built.skillTags.length ? { skills: built.skillTags } : {}),
    ...(built.attachmentTags.length ? { attachments: built.attachmentTags } : {}),
  };
}

export interface ManagedPromptTurnDeps {
  readonly host: AcpHostOptions;
  readonly text: string;
  readonly options: AcpPromptOptions;
  readonly turnAbort: AbortController;
  readonly lifetime: AbortSignal;
  readonly ensureConnected: () => Promise<{ connection: ClientConnection; sessionId: string }>;
  readonly canReceiveImages: () => boolean;
  readonly builtinKey: () => string | undefined;
  readonly primedGuide: () => boolean;
  readonly lastPermissionMode: () => AgentPermissionMode | undefined;
  readonly setPermissionMode: (mode: AgentPermissionMode) => void;
  readonly isReleased: () => boolean;
  readonly onStartStream: () => void;
  readonly onEndStream: (outcome: 'completed' | 'interrupted' | 'failed') => void;
  readonly formatError: (error: unknown, fallback: string) => Error;
  readonly onCleanup: (turnAbort: AbortController) => void;
}

/** 协调单轮对话的握手等待、提示拼装、流式回包与异常/取消收尾。 */
export async function runManagedPromptTurn(deps: ManagedPromptTurnDeps): Promise<void> {
  const { host, turnAbort, lifetime } = deps;
  let startedTurn = false;
  try {
    const { connection, sessionId } = await deps.ensureConnected();
    turnAbort.signal.throwIfAborted();
    const built = buildTurnPrompt({
      host,
      text: deps.text,
      options: deps.options,
      canReceiveImages: deps.canReceiveImages(),
      builtinKey: deps.builtinKey(),
      primedGuide: deps.primedGuide(),
      lastInformedPermissionMode: deps.lastPermissionMode(),
    });
    deps.setPermissionMode(built.permissionMode);
    host.log.startTurn(deps.text, built.references, buildTurnStartMeta(built));
    startedTurn = true;
    await executeAcpPromptTurn({
      connection,
      sessionId,
      prompt: built.prompt,
      turnAbort: turnAbort.signal,
      lifetime,
      isReleased: deps.isReleased,
      onStartStream: deps.onStartStream,
      onEndStream: deps.onEndStream,
      onSystemMessage: (msg) => host.log.add('system', { kind: 'text', text: msg }),
      formatError: deps.formatError,
    });
  } catch (error) {
    if (turnAbort.signal.aborted && !lifetime.aborted) {
      host.log.add('system', { kind: 'text', text: '已停止本轮生成。' });
      return;
    }
    // 用户已确认离开作品，握手阶段被打断的回合不再向界面报错。
    if (deps.isReleased()) return;
    if (!startedTurn && !lifetime.aborted) {
      host.log.add('system', { kind: 'text', text: '本轮生成失败。' });
    }
    throw error;
  } finally {
    deps.onCleanup(turnAbort);
  }
}

/** 执行单轮 session/prompt RPC 并按中止、离开作品或连接失败统一结算回合状态。 */
export async function executeAcpPromptTurn(input: {
  connection: ClientConnection;
  sessionId: string;
  prompt: ContentBlock[];
  turnAbort: AbortSignal;
  lifetime: AbortSignal;
  isReleased: () => boolean;
  onStartStream: () => void;
  onEndStream: (outcome: 'completed' | 'interrupted' | 'failed') => void;
  onSystemMessage: (text: string) => void;
  formatError: (error: unknown, fallback: string) => Error;
}): Promise<void> {
  let turnOutcome: 'completed' | 'interrupted' | 'failed' = 'completed';
  input.onStartStream();
  try {
    const { stopReason } = await input.connection.agent.request(
      'session/prompt',
      { sessionId: input.sessionId, prompt: input.prompt },
      { cancellationSignal: input.turnAbort, stopWaitingOnCancel: true },
    );
    if (stopReason === 'cancelled') turnOutcome = 'interrupted';
  } catch (error) {
    if (input.turnAbort.aborted && !input.lifetime.aborted) {
      turnOutcome = 'interrupted';
      input.onSystemMessage('已停止本轮生成。');
      return;
    }
    if (input.isReleased()) {
      turnOutcome = 'interrupted';
      input.onSystemMessage('离开作品时中断了本轮。');
      return;
    }
    turnOutcome = 'failed';
    throw input.formatError(error, '智能体请求失败');
  } finally {
    input.onEndStream(turnOutcome);
  }
}

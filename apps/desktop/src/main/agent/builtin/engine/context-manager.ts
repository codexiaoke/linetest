import { creativeGuideHint } from '../../session/creative-guides.js';
import type { ChatAttachmentTag, ChatSkillTag } from '@linetest/contracts';
import { z } from 'zod';
import { AgentTranscriptRecordSchema } from '../../../domains/work/index.js';
import {
  directorTools,
  type DirectorPromptOptions,
  type DirectorWorkPort,
  type ToolBlock,
} from '../../runtime/index.js';
import { TranscriptSchema } from '../worker-context.js';
import type { Redactor } from './redaction.js';

interface Input {
  text: string;
  options: DirectorPromptOptions;
  conversationId: string;
}
type Image = Extract<ToolBlock, { type: 'image' }>;

/** 系统提示已经包含技能目录，首次展开后在同一段对话中保持不变。状态变化只追加到用户消息。 */
export class ContextManager {
  readonly systemPrompt;
  readonly tools;
  private readonly available;
  private lastState = '';
  constructor(
    private readonly work: DirectorWorkPort,
    private readonly redact: Redactor,
  ) {
    this.systemPrompt = redact.text(work.skills.prompt('system'));
    this.available = work.skills.getState().availableSkills ?? [];
    this.tools = directorTools(work.listPluginTools(), redact.text);
  }

  private appendSkills(blocks: string[], ids: string[]) {
    const tags: ChatSkillTag[] = [];
    for (const id of new Set(ids)) {
      const info = this.available.find((entry) => entry.id === id);
      if (!info) continue;
      const body = this.work.skills.readSkill(id);
      tags.push({ id: this.redact.text(id), label: this.redact.text(info.label) });
      blocks.push(
        '【用户指定技能】' +
          info.label +
          '\n' +
          body.slice(0, 24_000) +
          (body.length > 24_000 ? '\n请用 inspect_work 的 skill 参数读取完整细则。' : ''),
      );
    }
    return tags;
  }

  private references(blocks: string[], { text, options, conversationId }: Input) {
    const resolved =
      options.references?.length || options.voiceNote
        ? this.work.resolveTurnReferences(
            options.references ?? [],
            text,
            options.voiceNote,
            conversationId,
          )
        : undefined;
    if (resolved?.text) blocks.push(resolved.text);
    return resolved?.references
      .filter((ref) => {
        const id = JSON.stringify({ ...ref, label: undefined });
        return this.redact.text(id) === id;
      })
      .map((ref) => ({
        ...ref,
        label: this.redact.text(ref.label ?? '引用'),
      }));
  }
  prepare({ text, options, conversationId }: Input) {
    const blocks = [text];
    const images: Image[] = [];
    const attachments: ChatAttachmentTag[] = [];
    const mode = this.work.getPermissionMode();
    const state = JSON.stringify({ mode, digest: this.work.getWorkStateDigest() });
    if (state !== this.lastState) {
      const hint = this.work.skills.prompt(
        mode === 'approval_required' ? 'permission-approval' : 'permission-auto',
      );
      blocks.push('<work-state-delta>\n' + state + '\n' + hint + '\n</work-state-delta>');
    }
    const guide = creativeGuideHint(this.work.creativeGuide?.());
    if (guide) blocks.push(guide);
    if (options.selection) {
      const { image, ...selection } = options.selection;
      blocks.push('【画布选区】' + JSON.stringify(selection));
      if (image) images.push({ type: 'image', ...image });
    }
    const references = this.references(blocks, { text, options, conversationId });
    const skills = this.appendSkills(blocks, options.skills ?? []);
    for (const attachment of options.attachments ?? []) {
      const name = this.redact.text(attachment.name);
      if (attachment.kind === 'image') {
        blocks.push('【视觉参考图】' + name + '，仅供视觉参考，不是时间轴素材。');
        images.push({ type: 'image', mimeType: attachment.mimeType, data: attachment.data });
        attachments.push({ kind: 'image', name });
      } else {
        blocks.push('【参考文稿】' + name + '\n' + attachment.text);
        attachments.push({ kind: 'document', name, bytes: attachment.bytes });
      }
    }
    return {
      text: this.redact.text(blocks.join('\n\n')),
      images,
      references,
      extra: { skills, attachments },
      commit: () => {
        this.lastState = state;
      },
    };
  }

  /** 版本不兼容或损坏时不把猜测出的历史交给厂商。保留原记录直到新快照成功覆盖。 */
  restore(conversationId: string, version: string): z.JSONType[] {
    let hint = '导演上下文记录损坏，本轮从新上下文开始，聊天记录仍保留。';
    try {
      const raw = this.work.readTranscript(conversationId);
      if (!raw) {
        this.lastState = '';
        return [];
      }
      const record = AgentTranscriptRecordSchema.parse(raw);
      if (record.conversationId !== conversationId) throw new Error('对话不匹配');
      if (record.piAiVersion === version) {
        const history = z.array(z.json()).parse(TranscriptSchema.parse(record.entries));
        return history.map((entry) => this.redact.tree(entry));
      }
      hint = '导演引擎版本已变化，本轮从新上下文开始，聊天记录仍保留。';
    } catch {
      // 本地异常可能带 SQLite 路径，统一使用受控说明。
    }
    this.lastState = '';
    this.work.log.addToConversation(conversationId, 'system', { kind: 'text', text: hint });
    return [];
  }
  save(conversationId: string, piAiVersion: string, entries: z.JSONType[]) {
    const safeEntries = z
      .array(z.json())
      .parse(TranscriptSchema.parse(entries.map((entry) => this.redact.tree(entry))));
    const record = AgentTranscriptRecordSchema.parse({
      conversationId,
      piAiVersion,
      updatedAt: new Date().toISOString(),
      entries: safeEntries,
    });
    this.work.saveTranscript(record);
  }
}

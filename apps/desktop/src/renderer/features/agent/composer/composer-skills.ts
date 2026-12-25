import {
  TICKS_PER_SECOND,
  isHostAsset,
  type AcpAvailableCommand,
  type DirectorSkillSummary,
  type PromptAttachment,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import type { DraftReference, WorkView } from '../../../shared/model';
import { matchingModels, type TaskTarget } from '../collaboration/names';
import { reviewTime } from '../review/review-labels';

export type DraftAttachment = PromptAttachment & {
  readonly id: string;
  readonly previewUrl?: string;
};

export interface ComposerCommandTrigger {
  readonly mode: 'skill' | 'mention';
  readonly symbol: '/' | '$' | '@';
  readonly query: string;
  readonly start: number;
  readonly end: number;
}

export type ComposerSkillItem = {
  readonly id: string;
  readonly label: string;
  readonly slug: string;
  readonly description: string;
  readonly category: 'genre' | 'capability' | 'custom' | 'acp';
};

export type MentionOption =
  WorkMention | { key: string; kind: 'model'; title: string; subtitle: string; target: TaskTarget };
interface WorkMention {
  readonly key: string;
  readonly kind: 'asset' | 'clip' | 'annotation';
  readonly title: string;
  readonly subtitle: string;
  readonly ref: DraftReference;
}

const APP_CONNECTOR_PREFIX = /^\$app-[0-9a-f]{16,}:/i;

function commandRank(name: string): number {
  if (APP_CONNECTOR_PREFIX.test(name)) return 2;
  return name.startsWith('$') ? 0 : 1;
}

function mapAcpCommand(cmd: AcpAvailableCommand): ComposerSkillItem {
  const isAppConnector = APP_CONNECTOR_PREFIX.test(cmd.name);
  const isDollarSkill = cmd.name.startsWith('$');
  const displayLabel = isAppConnector
    ? cmd.name.replace(APP_CONNECTOR_PREFIX, '')
    : isDollarSkill
      ? cmd.name.slice(1)
      : cmd.name;
  const slug = isAppConnector
    ? 'App'
    : isDollarSkill || cmd.name.startsWith('/')
      ? cmd.name
      : `/${cmd.name}`;
  return {
    id: `acp:${cmd.name}`,
    label: displayLabel,
    slug,
    description:
      cmd.description || (cmd.inputHint ? `参数：${cmd.inputHint}` : '智能体原生技能/指令'),
    category: 'acp',
  };
}

/** 合并 Linetest 内置/自定义导演技能与当前 ACP 通道上报的原生技能和斜杠指令。 */
export function mergeComposerSkills(
  directorSkills: readonly DirectorSkillSummary[],
  acpCommands: readonly AcpAvailableCommand[] | undefined,
): ComposerSkillItem[] {
  const items: ComposerSkillItem[] = directorSkills.map((s) => ({
    id: s.id,
    label: s.label,
    slug: `/${s.id}`,
    description: s.description,
    category: s.category,
  }));
  if (!acpCommands?.length) return items;
  const sorted = [...acpCommands].sort(
    (a, b) => commandRank(a.name) - commandRank(b.name) || a.name.localeCompare(b.name),
  );
  return [...items, ...sorted.map(mapAcpCommand)];
}

export function formatFileBytes(bytes: number | undefined): string {
  if (bytes === undefined) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * 从输入框当前文本与光标位置检测是否处于 `/` / `$`（含中文输入法 `¥` / `￥`）或 `@`（引用）触发态。
 * 金额写法（如 `$50`、`¥100`、`￥99`）以数字开头时不触发技能面板，URL 与邮箱不触发 `/` / `@`。
 */
export function detectCommandTrigger(text: string, caret: number): ComposerCommandTrigger | null {
  const before = text.slice(0, caret);
  const dollarMatch =
    /(^|[\s\n\u4e00-\u9fff，。！？；：、“”‘’（(【[])([$¥￥])([^\s/@$¥￥\n]*)$/.exec(before);
  if (dollarMatch) {
    const query = dollarMatch[3] ?? '';
    if (/^\d/.test(query)) return null;
    return {
      mode: 'skill',
      symbol: '$',
      query,
      start: caret - query.length - 1,
      end: caret,
    };
  }
  const match =
    /(^|[\s，。！、：（(\u4e00-\u9fff])(@)([^\s/@$]*)$/u.exec(before) ??
    /(^|\s)(\/)([^\s/@$]*)$/u.exec(before);
  if (!match) return null;
  const symbol = match[2] as '/' | '@';
  const query = match[3] ?? '';
  return {
    mode: symbol === '@' ? 'mention' : 'skill',
    symbol,
    query,
    start: caret - query.length - 1,
    end: caret,
  };
}

export function filterSkills(
  skills: readonly ComposerSkillItem[],
  query: string,
  symbol: '/' | '$' | '@' = '/',
): ComposerSkillItem[] {
  const q = query.trim().toLowerCase();
  const base =
    symbol === '$'
      ? skills.filter((s) => s.category === 'acp' && s.id.startsWith('acp:$'))
      : skills;
  if (!q) return [...base];
  return base.filter(
    (s) =>
      s.label.toLowerCase().includes(q) ||
      s.id.toLowerCase().includes(q) ||
      s.slug.toLowerCase().includes(q) ||
      s.description.toLowerCase().includes(q),
  );
}

function buildClipMentions(view: WorkView, q: string): MentionOption[] {
  const options: MentionOption[] = [];
  const timingByClip = new Map(view.timeline.clips.map((t) => [t.clipId, t]));
  for (const track of view.work.tracks) {
    // 优先展示画面与叠加片段，过滤无标题的零碎音效/配音块以免淹没主画
    const isVisualTrack = track.kind === 'main' || track.kind === 'overlay';
    if (!isVisualTrack && !q) continue;
    for (const clip of track.clips) {
      const title = clip.title || '未命名片段';
      if (q && !title.toLowerCase().includes(q) && !track.title.toLowerCase().includes(q)) continue;
      const timing = timingByClip.get(clip.id);
      const rangeText = timing
        ? `${reviewTime(timing.range.startTick)}–${reviewTime(timing.range.endTick)}`
        : '';
      options.push({
        key: `clip:${clip.id}`,
        kind: 'clip',
        title,
        subtitle: [track.title, rangeText].filter(Boolean).join(' · '),
        ref: { kind: 'clip', clipId: clip.id, label: title },
      });
    }
  }
  return options;
}

function buildAssetMentions(view: WorkView, q: string): MentionOption[] {
  const options: MentionOption[] = [];
  for (const asset of view.work.assets) {
    if (asset.kind !== 'video' && asset.kind !== 'image' && asset.kind !== 'audio') continue;
    // 排除宿主自动合成的 tts-* / bgm-* / sfx-*，避免内部临时音轨淹没用户素材
    if (isHostAsset(asset)) continue;
    const name = asset.location.path.split(/[\\/]/).at(-1) || '未命名素材';
    const kindLabel =
      asset.kind === 'video' ? '视频素材' : asset.kind === 'image' ? '图片素材' : '音频素材';
    if (q && !name.toLowerCase().includes(q) && !kindLabel.includes(q)) continue;
    const dur = asset.durationTicks !== undefined ? ` · ${reviewTime(asset.durationTicks)}` : '';
    options.push({
      key: `asset:${asset.id}`,
      kind: 'asset',
      title: name,
      subtitle: `${kindLabel}${dur}`,
      ref: { kind: 'asset', assetId: asset.id, label: name },
    });
  }
  return options;
}

function buildAnnotationMentions(view: WorkView, q: string): MentionOption[] {
  const options: MentionOption[] = [];
  for (const note of view.work.annotations) {
    if (note.status !== 'open') continue;
    if (q && !note.text.toLowerCase().includes(q)) continue;
    const sec = `${(note.atTick / TICKS_PER_SECOND).toFixed(1)}s`;
    options.push({
      key: `annotation:${note.id}`,
      kind: 'annotation',
      title: note.text,
      subtitle: `待处理批注 · ${sec}`,
      ref: { kind: 'annotation', annotationId: note.id, label: note.text },
    });
  }
  return options;
}

export function buildMentionOptions(
  view: WorkbenchSnapshot['view'],
  query: string,
  targets: readonly TaskTarget[] = [],
): MentionOption[] {
  if (view.status === 'empty') return [];
  const q = query.trim().toLowerCase();
  return [
    ...matchingModels(targets, q).map((target) => ({
      kind: 'model' as const,
      key: 'model:' + target.id,
      target,
      title: target.label.split(' / ').slice(1).join(' / ') || target.label,
      subtitle: target.id === 'codex' ? '本机' : (target.label.split(' / ')[0] ?? ''),
    })),
    ...buildClipMentions(view, q),
    ...buildAssetMentions(view, q),
    ...buildAnnotationMentions(view, q),
  ].slice(0, 24);
}

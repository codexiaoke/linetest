import { useState } from 'react';
import {
  formatShortCardId,
  SCENE_TEMPLATE_CATALOG,
  TICKS_PER_SECOND,
  WORK_VISUAL_THEME_PRESETS,
} from '@linetest/contracts';
import {
  AlertCircleIcon,
  ArrowRight01Icon,
  Cancel01Icon,
  EyeIcon,
  FileScriptIcon,
  SparklesIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons';
import { Badge, Button, Icon, Select, Slider, Switch } from '../../shared/ui';
import { TRANSITIONS, type Send } from '../../shared/model';
import { tuneCard, type Card } from './card-responses';
import m from './ModificationCardView.module.css';

const STATUS_LABELS = {
  pending: '待审阅',
  blocked_by_lock: '定稿锁拦截',
  accepted: '已接受',
  rejected: '已拒绝',
  superseded: '已被取代',
  withdrawn: '已撤回',
} as const;

const TRANSITION_LABELS = {
  ...TRANSITIONS,
  fade: '交叉叠化',
  push: '推移',
  slide: '滑入',
};

const EFFECT_LABELS = {
  color_grade: '电影调色',
  zoom: '局部缩放',
  focus: '聚光高亮',
  privacy: '隐私打码',
  cursor: '光标平滑',
  gain: '音量增益',
};

export interface CommandPresentation {
  group: string;
  tag: string;
  tone?: 'add' | 'remove' | 'accent';
  /** 核心动作描述：排在片段标题之前且不加省略号截断，窄右栏下始终完整可读。 */
  action?: string;
  /** 涉及的目标对象（如片段标题或轨道），空间不足时单行省略并在 title 中保留完整文本。 */
  target: string;
  /** 紧凑右对齐元信息（如时间区间、画幅、色值等短标记）。 */
  detail?: string;
  /** 独立换行的次级说明（如模板 take 名称、候选/特效 ID、播放与混音细节），不挤占主行宽度。 */
  subDetail?: string;
}

function formatSec(ticks: number): string {
  const sec = ticks / TICKS_PER_SECOND;
  if (Math.abs(sec - Math.round(sec)) < 0.005) return `${Math.round(sec)}.0s`;
  return `${sec.toFixed(2).replace(/0$/, '')}s`;
}

function formatRange(startTick: number, endTick: number): string {
  return `${formatSec(startTick)}–${formatSec(endTick)}`;
}

/** 将结构化剪辑命令转换为创作者可读的中文摘要与时间刻度（秒）。 */
export function describeCommand(
  cmd: Card['commands'][number],
  clipTitles?: ReadonlyMap<string, string>,
): CommandPresentation {
  const clipName = (id: string) => clipTitles?.get(id) ?? id;
  switch (cmd.type) {
    case 'add_clip':
      return {
        group: '新增片段',
        tag: '新增',
        tone: 'add',
        target: cmd.clip.title || cmd.clip.id,
        detail: formatRange(cmd.clip.range.startTick, cmd.clip.range.endTick),
      };
    case 'remove_clip':
      return {
        group: '删除片段',
        tag: '删除',
        tone: 'remove',
        target: clipName(cmd.clipId),
      };
    case 'move_clip':
      return {
        group: '移动',
        tag: '移动',
        target: clipName(cmd.clipId),
        detail: `→ ${formatSec(cmd.startTick)}`,
      };
    case 'trim_clip':
      return {
        group: '裁切',
        tag: '裁切',
        tone: 'accent',
        target: clipName(cmd.clipId),
        detail: formatRange(cmd.range.startTick, cmd.range.endTick),
      };
    case 'split_clip':
      return {
        group: '拆分',
        tag: '拆分',
        tone: 'accent',
        target: clipName(cmd.clipId),
        detail: `@ ${formatSec(cmd.atTick)}`,
      };
    case 'set_aspect_ratio':
      return {
        group: '画幅',
        tag: '画幅',
        tone: 'accent',
        action: `切换为 ${cmd.aspectRatio}`,
        target: '',
      };
    case 'set_visual_theme':
      return {
        group: '成片风格',
        tag: '风格',
        tone: 'accent',
        target:
          '成片风格 · ' +
          (WORK_VISUAL_THEME_PRESETS.find((p) => p.id === cmd.visualTheme.presetId)?.label ??
            '自定义配色'),
        ...(!cmd.visualTheme.presetId && { detail: cmd.visualTheme.background }),
      };
    case 'add_take':
      return {
        group: '新候选',
        tag: '新候选',
        tone: 'add',
        action: '新增候选',
        target: `片段 ${clipName(cmd.clipId)}`,
        subDetail: cmd.take.label,
      };
    case 'switch_take':
      return {
        group: '切换候选',
        tag: '切换候选',
        tone: 'accent',
        target: clipName(cmd.clipId),
        subDetail: cmd.takeId,
      };
    case 'remove_take':
      return {
        group: '删候选',
        tag: '删候选',
        tone: 'remove',
        target: clipName(cmd.clipId),
        subDetail: cmd.takeId,
      };
    case 'set_anchor':
      return {
        group: '锚点',
        tag: '锚点',
        target: clipName(cmd.clipId),
        detail: cmd.anchor ? '已绑定' : '清除',
      };
    case 'set_transform':
      return {
        group: '构图',
        tag: '构图',
        target: clipName(cmd.clipId),
        detail: cmd.aspectRatio,
      };
    case 'add_effect':
    case 'update_effect': {
      const { effect } = cmd;
      const label =
        effect.kind === 'annotation'
          ? {
              circle: '圈注',
              underline: '下划线',
              leader: '指示线',
              highlighter: '荧光笔',
              brace: '花括号',
              stamp: '印章',
            }[effect.shape]
          : EFFECT_LABELS[effect.kind];
      const adding = cmd.type === 'add_effect';
      return {
        group: '特效',
        tag: adding ? '特效' : '改特效',
        tone: adding ? 'add' : 'accent',
        action: label,
        target: clipName(cmd.clipId),
        detail: formatRange(effect.range.startTick, effect.range.endTick),
      };
    }
    case 'remove_effect':
      return {
        group: '特效',
        tag: '删特效',
        tone: 'remove',
        target: clipName(cmd.clipId),
        subDetail: cmd.effectId,
      };
    case 'add_transition':
    case 'update_transition': {
      const t = cmd.transition;
      const adding = cmd.type === 'add_transition';
      const direction =
        t.direction && ['push', 'slide', 'wipe'].includes(t.kind)
          ? { left: '向左', right: '向右', up: '向上', down: '向下' }[t.direction]
          : '';
      return {
        group: '转场',
        tag: adding ? '转场' : '改转场',
        tone: adding ? 'add' : 'accent',
        action: `${direction}${TRANSITION_LABELS[t.kind]}`,
        target: `${clipName(t.fromClipId)} → ${clipName(t.toClipId)}`,
        detail: formatSec(t.durationTicks),
      };
    }
    case 'remove_transition':
      return {
        group: '转场',
        tag: '删转场',
        tone: 'remove',
        target: cmd.transitionId,
      };
    case 'update_primitive':
      return {
        group: '画面元素',
        tag: '原语',
        tone: 'accent',
        target: clipName(cmd.clipId),
        subDetail: cmd.object.id,
      };
    case 'add_annotation':
      return {
        group: '批注',
        tag: '批注',
        tone: 'add',
        target: cmd.annotation.text,
      };
    case 'update_annotation':
      return {
        group: '批注',
        tag: '改批注',
        tone: 'accent',
        target: cmd.annotation.text,
      };
    case 'add_track':
      return {
        group: '轨道',
        tag: '增轨道',
        tone: 'add',
        target: cmd.track.title || cmd.track.id,
        detail: cmd.track.kind,
      };
    case 'set_track_audio': {
      const changes: string[] = [];
      if (cmd.muted !== undefined) changes.push(cmd.muted ? '静音' : '取消静音');
      if (cmd.solo !== undefined) changes.push(cmd.solo ? '独奏' : '取消独奏');
      if (cmd.gainDb !== undefined) changes.push(`${cmd.gainDb} dB`);
      return {
        group: '声音',
        tag: '轨道混音',
        target: cmd.trackId,
        ...(changes.length > 0 && { subDetail: changes.join(' · ') }),
      };
    }
    case 'set_audio_mix':
      return {
        group: '声音',
        tag: '作品混音',
        action: cmd.audioMix.duckingEnabled
          ? `启用人声闪避 · ${cmd.audioMix.duckingGainDb} dB`
          : '关闭人声闪避',
        target: '',
      };
    case 'set_pronunciation_dict':
      return {
        group: '声音',
        tag: '读音词典',
        target: `${cmd.rules.length} 条规则`,
      };
    case 'set_media_playback': {
      const { playback } = cmd;
      let detail = '恢复默认播放';
      if (playback?.mode === 'freeze') detail = `定格 · 源帧 ${playback.sourceFrame}`;
      else if (playback?.mode === 'play') {
        const parts = [`${playback.speed} 倍速`];
        if (playback.reverse) parts.push('倒放');
        if (playback.loop) parts.push('循环');
        detail = parts.join(' · ');
      }
      return {
        group: '媒体播放',
        tag: '播放设置',
        target: clipName(cmd.clipId),
        subDetail: detail,
      };
    }
  }
}

function matchSceneTemplateFromPath(path: string) {
  const fileName = path.split('/').at(-1) ?? '';
  return SCENE_TEMPLATE_CATALOG.find((meta) => fileName.startsWith(`${meta.id}-`));
}

/**
 * 将修改卡的命令序列转译为面向创作者的变更明细：
 * 成对的模板原位替换（add_take + switch_take）合并为一条结构化说明，
 * 核心动作「新增模板 take 并切换」置于首行永不截断，片段标题独立截断，模板 take 名称换行展示为次级文字。
 */
export function describeCommands(
  commands: readonly Card['commands'][number][],
  clipTitles?: ReadonlyMap<string, string>,
): CommandPresentation[] {
  const clipName = (id: string) => clipTitles?.get(id) ?? id;
  const rows: CommandPresentation[] = [];
  for (let i = 0; i < commands.length; i += 1) {
    const cmd = commands[i];
    if (!cmd) continue;
    const next = commands[i + 1];
    if (
      cmd.type === 'add_take' &&
      next?.type === 'switch_take' &&
      next.clipId === cmd.clipId &&
      next.takeId === cmd.take.id &&
      cmd.take.payload.kind === 'custom_scene'
    ) {
      const template = matchSceneTemplateFromPath(cmd.take.payload.path);
      if (template) {
        rows.push({
          group: '替换模板',
          tag: '替换模板',
          tone: 'accent',
          action: '新增模板 take 并切换',
          target: `片段 ${clipName(cmd.clipId)}`,
          subDetail: cmd.take.label || template.label,
        });
        i += 1;
        continue;
      }
    }
    rows.push(describeCommand(cmd, clipTitles));
  }
  return rows;
}

function summarizeCommandGroups(items: readonly CommandPresentation[]) {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item.group, (counts.get(item.group) ?? 0) + 1);
  }
  return [...counts.entries()].map(([label, count]) => ({ label, count }));
}

function CommandDetailBody({
  described,
  stagingScenePaths,
}: {
  described: readonly CommandPresentation[];
  stagingScenePaths: readonly string[];
}) {
  return (
    <div className={m.commandList} role="list">
      {described.map((row, idx) => (
        <div
          key={idx}
          className={m.commandRow}
          data-stacked={row.action || row.subDetail ? 'true' : undefined}
          role="listitem"
        >
          <div className={m.cmdPrimary}>
            <span className={m.cmdTag} data-kind={row.tone}>
              {row.tag}
            </span>
            {row.action ? (
              <span className={m.cmdAction}>{row.action}</span>
            ) : (
              <span className={m.cmdTarget} title={row.target}>
                {row.target}
              </span>
            )}
            {row.detail && (
              <span className={m.cmdDetail} title={row.detail}>
                {row.detail}
              </span>
            )}
          </div>
          {row.action && row.target && (
            <div className={m.cmdTargetLine} title={row.target}>
              {row.target}
            </div>
          )}
          {row.subDetail && (
            <div className={m.cmdSubDetail} title={row.subDetail}>
              {row.subDetail}
            </div>
          )}
        </div>
      ))}
      {stagingScenePaths.length > 0 && (
        <div className={m.stagingList}>
          {stagingScenePaths.map((path) => (
            <code key={path} className={m.stagingPath} title={path}>
              <Icon icon={FileScriptIcon} size={11} />
              <span className={m.stagingPathText}>{path}</span>
            </code>
          ))}
        </div>
      )}
    </div>
  );
}

/** 单条已处理、被取代或已撤回修改卡的紧凑单行条目：默认仅占一行，点开可回查具体变更明细。 */
function CompactSettledCardRow({
  card,
  clipTitles,
}: {
  card: Card;
  clipTitles?: ReadonlyMap<string, string> | undefined;
}) {
  const [open, setOpen] = useState(false);
  const described = describeCommands(card.commands, clipTitles);
  const shortId = formatShortCardId(card.cardId);

  if (card.status === 'superseded' || card.status === 'withdrawn') {
    const headline =
      card.status === 'superseded'
        ? card.supersededByCardId
          ? `${shortId} 已被 ${formatShortCardId(card.supersededByCardId)} 取代`
          : `${shortId} 已被取代`
        : card.withdrawnReason
          ? `${shortId} 已撤回：${card.withdrawnReason}`
          : `${shortId} 已撤回`;
    return (
      <article className={m.compactRow} data-status={card.status}>
        <Button
          size="xs"
          variant="ghost"
          className={m.compactToggle}
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
        >
          <span className={m.compactIcon} data-status={card.status} aria-hidden="true">
            <Icon icon={Cancel01Icon} size={12} />
          </span>
          <span className={m.compactSummary} title={`${headline} · ${card.summary}`}>
            {headline}
          </span>
          <span className={m.chevron} aria-hidden="true">
            <Icon icon={ArrowRight01Icon} size={11} />
          </span>
        </Button>
        {open && (
          <div className={m.invalidatedDetail}>
            <div className={m.invalidatedSummary}>原提案：{card.summary}</div>
            {(described.length > 0 || card.stagingScenePaths.length > 0) && (
              <CommandDetailBody described={described} stagingScenePaths={card.stagingScenePaths} />
            )}
          </div>
        )}
      </article>
    );
  }

  const accepted = card.status === 'accepted';
  return (
    <article className={m.compactRow} data-status={card.status}>
      <Button
        size="xs"
        variant="ghost"
        className={m.compactToggle}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className={m.compactIcon} data-status={card.status} aria-hidden="true">
          <Icon icon={accepted ? Tick02Icon : Cancel01Icon} size={12} />
        </span>
        <code className={m.compactShortId} title={card.cardId}>
          {shortId}
        </code>
        <span className={m.compactSummary} title={card.summary}>
          {card.summary}
        </span>
        {described.length > 0 && <span className={m.compactCount}>{described.length} 项</span>}
        <span className={m.compactStatus}>{STATUS_LABELS[card.status]}</span>
        <span className={m.chevron} aria-hidden="true">
          <Icon icon={ArrowRight01Icon} size={11} />
        </span>
      </Button>
      {open && (described.length > 0 || card.stagingScenePaths.length > 0) && (
        <CommandDetailBody described={described} stagingScenePaths={card.stagingScenePaths} />
      )}
    </article>
  );
}

/**
 * 同一轮回复中所有已自动生效或已审阅的修改卡，默认收成一行极简透明折叠条，
 * 避免高权限自动成片时在对话流中堆叠大量卡片；点开后按紧凑单行逐条展开核查。
 */
export function SettledModificationsGroup({
  cards,
  clipTitles,
}: {
  cards: readonly Card[];
  clipTitles?: ReadonlyMap<string, string> | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  if (cards.length === 0) return null;

  const acceptedCount = cards.filter((c) => c.status === 'accepted').length;
  const rejectedCount = cards.length - acceptedCount;
  const totalCommands = cards.reduce((sum, c) => sum + c.commands.length, 0);

  let label: string;
  if (cards.length === 1 && cards[0]) {
    const only = cards[0];
    const prefix = only.status === 'accepted' ? '已应用修改' : '已拒绝修改';
    label = `${prefix}：${only.summary}`;
  } else if (rejectedCount === 0) {
    label = `已应用 ${acceptedCount} 项修改`;
  } else if (acceptedCount === 0) {
    label = `已拒绝 ${rejectedCount} 项修改`;
  } else {
    label = `已应用 ${acceptedCount} 项 · 已拒绝 ${rejectedCount} 项修改`;
  }

  return (
    <div className={m.settledGroup}>
      <Button
        size="xs"
        variant="ghost"
        className={m.settledToggle}
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
      >
        <span
          className={m.compactIcon}
          data-status={acceptedCount > 0 ? 'accepted' : 'rejected'}
          aria-hidden="true"
        >
          <Icon icon={acceptedCount > 0 ? Tick02Icon : Cancel01Icon} size={12} />
        </span>
        <span className={m.settledLabel}>{label}</span>
        {totalCommands > 0 && <span className={m.compactCount}>共 {totalCommands} 处变更</span>}
        <span className={m.chevron} aria-hidden="true">
          <Icon icon={ArrowRight01Icon} size={12} />
        </span>
      </Button>
      {expanded && (
        <div className={m.settledList}>
          {cards.map((card) => (
            <CompactSettledCardRow key={card.cardId} card={card} clipTitles={clipTitles} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * 修改提案卡：
 * - 待审阅 / 定稿锁拦截：以瘦身卡片呈现（短 ID、摘要与状态同行，变更明细与暂存路径收在折叠区内，保留试看、调参与审批）；
 * - 已接受 / 已拒绝 / 已被取代 / 已撤回：压为紧凑单行条目，默认不占聊天流版面，不显示审批按钮，点开可随时回查明细。
 */
export function ModificationCardView({
  card,
  send,
  previewId,
  clipTitles,
  batchAccepting = false,
}: {
  card: Card;
  send: Send;
  previewId: string | undefined;
  clipTitles?: ReadonlyMap<string, string> | undefined;
  batchAccepting?: boolean;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const blocked = card.status === 'blocked_by_lock';
  const pending = card.status === 'pending';
  const preview = card.cardId === previewId;

  if (!pending && !blocked) {
    return <CompactSettledCardRow card={card} clipTitles={clipTitles} />;
  }

  const described = describeCommands(card.commands, clipTitles);
  const groups = summarizeCommandGroups(described);
  const shortId = formatShortCardId(card.cardId);

  const badgeTone = blocked ? 'danger' : preview ? 'accent' : 'warning';
  const badgeText = preview ? '正在试看' : STATUS_LABELS[card.status];

  const tune = (paramId: string, value: boolean | string | number) =>
    void send(tuneCard(card, paramId, value));

  return (
    <article className={m.card} data-status={card.status} data-preview={preview || undefined}>
      <header className={m.head}>
        <span className={m.headTitle}>
          <Icon icon={blocked ? AlertCircleIcon : SparklesIcon} size={13} />
          <code className={m.shortId} title={card.cardId}>
            {shortId}
          </code>
          <strong className={m.summary}>{card.summary}</strong>
        </span>
        <Badge tone={badgeTone}>{badgeText}</Badge>
      </header>

      {blocked && (
        <p className={m.blockedNote}>
          <Icon icon={AlertCircleIcon} size={13} />
          <span>请先解锁涉及的片段或元素，再接受修改。</span>
        </p>
      )}

      {(described.length > 0 || card.stagingScenePaths.length > 0) && (
        <div className={m.detailsWrap}>
          <Button
            size="xs"
            variant="ghost"
            className={m.detailsToggle}
            aria-expanded={detailsOpen}
            onClick={() => setDetailsOpen((open) => !open)}
          >
            <span className={m.chevron} aria-hidden="true">
              <Icon icon={ArrowRight01Icon} size={12} />
            </span>
            <span>变更明细 · {described.length} 项</span>
            {groups.length > 0 && (
              <span className={m.inlineDigest}>
                {groups.map((g) => `${g.label}×${g.count}`).join(' · ')}
              </span>
            )}
          </Button>
          {detailsOpen && (
            <CommandDetailBody described={described} stagingScenePaths={card.stagingScenePaths} />
          )}
        </div>
      )}

      {card.tunableParams.length > 0 && (
        <fieldset disabled={!pending && !blocked} className={m.params}>
          {card.tunableParams.map((p) => (
            <div key={p.id} className={m.param}>
              <span>{p.label}</span>
              {p.kind === 'slider' ? (
                <>
                  <output>{p.value}</output>
                  <Slider
                    aria-label={p.label}
                    min={p.min}
                    max={p.max}
                    step={p.step}
                    value={p.value}
                    disabled={!pending && !blocked}
                    onChange={(v) => tune(p.id, v)}
                  />
                </>
              ) : p.kind === 'toggle' ? (
                <Switch
                  aria-label={p.label}
                  checked={p.value}
                  disabled={!pending && !blocked}
                  onChange={(v) => tune(p.id, v)}
                />
              ) : (
                <Select
                  aria-label={p.label}
                  value={p.value}
                  disabled={!pending && !blocked}
                  options={p.options.map((value) => ({ value, label: value }))}
                  onChange={(v) => tune(p.id, v)}
                />
              )}
            </div>
          ))}
        </fieldset>
      )}

      <div className={m.actions}>
        <Button
          size="sm"
          variant="subtle"
          className={preview ? m.previewActive : undefined}
          disabled={blocked}
          onClick={() =>
            void send({
              type: 'review_card',
              cardId: card.cardId,
              action: preview ? 'end_preview' : 'preview',
            })
          }
        >
          <Icon icon={EyeIcon} size={13} />
          {preview ? '退出试看' : '试看'}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className={m.rejectBtn}
          disabled={pending && batchAccepting}
          onClick={() => void send({ type: 'review_card', cardId: card.cardId, action: 'reject' })}
        >
          拒绝
        </Button>
        <Button
          size="sm"
          variant="primary"
          className={m.acceptBtn}
          disabled={blocked || batchAccepting}
          onClick={() => void send({ type: 'review_card', cardId: card.cardId, action: 'accept' })}
        >
          接受
        </Button>
      </div>
    </article>
  );
}

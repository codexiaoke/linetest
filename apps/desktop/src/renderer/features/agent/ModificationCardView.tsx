import { useState } from 'react';
import { TICKS_PER_SECOND, WORK_VISUAL_THEME_PRESETS } from '@linetest/contracts';
import {
  AlertCircleIcon,
  ArrowRight01Icon,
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
} as const;

const TRANSITION_LABELS = {
  ...TRANSITIONS,
  fade: '交叉叠化',
  push: '推移',
  slide: '滑入',
};

const EFFECT_LABELS = {
  zoom: '局部缩放',
  focus: '聚光高亮',
  privacy: '隐私打码',
  cursor: '光标平滑',
  gain: '音量增益',
};

interface CommandPresentation {
  group: string;
  tag: string;
  tone?: 'add' | 'remove' | 'accent';
  target: string;
  detail?: string;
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
        target: `切换为 ${cmd.aspectRatio}`,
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
        target: `${clipName(cmd.clipId)} · ${cmd.take.label}`,
      };
    case 'switch_take':
      return {
        group: '切换候选',
        tag: '切换候选',
        tone: 'accent',
        target: clipName(cmd.clipId),
        detail: cmd.takeId,
      };
    case 'remove_take':
      return {
        group: '删候选',
        tag: '删候选',
        tone: 'remove',
        target: clipName(cmd.clipId),
        detail: cmd.takeId,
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
        target: `${clipName(cmd.clipId)} · ${label}`,
        detail: formatRange(effect.range.startTick, effect.range.endTick),
      };
    }
    case 'remove_effect':
      return {
        group: '特效',
        tag: '删特效',
        tone: 'remove',
        target: clipName(cmd.clipId),
        detail: cmd.effectId,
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
        target: `${direction}${TRANSITION_LABELS[t.kind]}（${clipName(t.fromClipId)} → ${clipName(t.toClipId)}）`,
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
        detail: cmd.object.id,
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
        ...(changes.length > 0 && { detail: changes.join(' · ') }),
      };
    }
    case 'set_audio_mix':
      return {
        group: '声音',
        tag: '作品混音',
        target: cmd.audioMix.duckingEnabled
          ? `启用人声闪避 · ${cmd.audioMix.duckingGainDb} dB`
          : '关闭人声闪避',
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
        detail,
      };
    }
  }
}

function summarizeCommandGroups(items: readonly CommandPresentation[]) {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item.group, (counts.get(item.group) ?? 0) + 1);
  }
  return [...counts.entries()].map(([label, count]) => ({ label, count }));
}

/**
 * 修改提案卡：
 * - 头部呈现提案摘要、状态徽标与按类别聚合的变更统计；
 * - 变更明细默认折叠，展开后在限高滚动区内以中文与秒数呈现，避免数十条命令撑爆对话流；
 * - 宿主卡片状态决定试看和定稿拦截，批量审阅期间暂停售理待审单卡的接受和拒绝。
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

  const described = card.commands.map((cmd) => describeCommand(cmd, clipTitles));
  const groups = summarizeCommandGroups(described);

  const badgeTone = blocked
    ? 'danger'
    : preview
      ? 'accent'
      : pending
        ? 'warning'
        : card.status === 'accepted'
          ? 'success'
          : 'default';
  const badgeText = preview ? '正在试看' : STATUS_LABELS[card.status];

  const tune = (paramId: string, value: boolean | string | number) =>
    void send(tuneCard(card, paramId, value));

  return (
    <article className={m.card} data-status={card.status} data-preview={preview || undefined}>
      <header className={m.head}>
        <span className={m.headTitle}>
          <Icon
            icon={
              blocked ? AlertCircleIcon : card.status === 'accepted' ? Tick02Icon : SparklesIcon
            }
            size={13}
          />
          <span>修改卡</span>
        </span>
        <Badge tone={badgeTone}>{badgeText}</Badge>
      </header>

      <p className={m.summary}>{card.summary}</p>

      {blocked && (
        <p className={m.blockedNote}>
          <Icon icon={AlertCircleIcon} size={13} />
          <span>请先解锁涉及的片段或元素，再接受修改。</span>
        </p>
      )}

      {groups.length > 0 && (
        <div className={m.digestRow} aria-label="变更统计">
          {groups.map((g) => (
            <span key={g.label} className={m.digestChip}>
              <span>{g.label}</span>
              <span className={m.digestCount}>×{g.count}</span>
            </span>
          ))}
        </div>
      )}

      {described.length > 0 && (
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
          </Button>
          {detailsOpen && (
            <div className={m.commandList} role="list">
              {described.map((row, idx) => (
                <div key={idx} className={m.commandRow} role="listitem">
                  <span className={m.cmdTag} data-kind={row.tone}>
                    {row.tag}
                  </span>
                  <span className={m.cmdTarget} title={row.target}>
                    {row.target}
                  </span>
                  {row.detail && <span className={m.cmdDetail}>{row.detail}</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {card.stagingScenePaths.length > 0 && (
        <div className={m.stagingList}>
          {card.stagingScenePaths.map((path) => (
            <code key={path} className={m.stagingPath} title={path}>
              <Icon icon={FileScriptIcon} size={12} />
              <span>{path}</span>
            </code>
          ))}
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

      {(pending || blocked) && (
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
            onClick={() =>
              void send({ type: 'review_card', cardId: card.cardId, action: 'reject' })
            }
          >
            拒绝
          </Button>
          <Button
            size="sm"
            variant="primary"
            className={m.acceptBtn}
            disabled={blocked || batchAccepting}
            onClick={() =>
              void send({ type: 'review_card', cardId: card.cardId, action: 'accept' })
            }
          >
            接受
          </Button>
        </div>
      )}
    </article>
  );
}

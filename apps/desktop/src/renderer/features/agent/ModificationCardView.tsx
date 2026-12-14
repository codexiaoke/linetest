import { useState } from 'react';
import { formatShortCardId } from '@linetest/contracts';
import { cardSummary, describeCommands, type CommandPresentation } from './describe-command';
import { displayName, optionLabel, type ReviewView } from './review-labels';
import {
  AlertCircleIcon,
  ArrowRight01Icon,
  Cancel01Icon,
  EyeIcon,
  SparklesIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons';
import { Badge, Button, Icon, Select, Slider, Switch } from '../../shared/ui';
import { userError, type Send } from '../../shared/model';
import { tuneCard, type Card } from './card-responses';
import m from './ModificationCardView.module.css';

const STATUS_LABELS = {
  pending: '待审阅',
  blocked_by_lock: '涉及已定稿内容',
  accepted: '已接受',
  undone: '已撤销',
  rejected: '已拒绝',
  superseded: '已被取代',
  withdrawn: '已撤回',
} as const;

const CARD_HINT = '修改卡编号，可以在对话里提到它';

function summarizeCommandGroups(items: readonly CommandPresentation[]) {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item.group, (counts.get(item.group) ?? 0) + 1);
  }
  return [...counts.entries()].map(([label, count]) => ({ label, count }));
}

function CommandDetailBody({
  described,
  card,
}: {
  described: readonly CommandPresentation[];
  card: Card;
}) {
  const [technical, setTechnical] = useState(false);
  return (
    <div>
      <div className={m.commandList} role="list">
        {described.map((row, idx) => (
          <div key={idx} className={m.commandRow} role="listitem">
            <div className={m.cmdPrimary}>
              <span className={m.cmdTag} data-kind={row.tone}>
                {row.group}
              </span>
              <span className={m.cmdAction}>{row.text}</span>
            </div>
            {row.detail && <div className={m.cmdSubDetail}>{row.detail}</div>}
          </div>
        ))}
        {card.stagingScenePaths.length > 0 &&
          !card.commands.some((cmd) => cmd.type === 'add_clip') && (
            <div className={m.cmdSubDetail}>
              {card.stagingScenePaths.length === 1
                ? '新建一个画面'
                : `新建 ${card.stagingScenePaths.length} 个画面`}
            </div>
          )}
      </div>
      <Button
        size="xs"
        variant="ghost"
        className={m.detailsToggle}
        aria-expanded={technical}
        onClick={() => setTechnical((open) => !open)}
      >
        <span className={m.chevron} aria-hidden="true">
          <Icon icon={ArrowRight01Icon} size={12} />
        </span>
        技术详情
      </Button>
      {technical && <pre className={m.technical}>{JSON.stringify(card, null, 2)}</pre>}
    </div>
  );
}

function EditWarnings({ card }: { card: Card }) {
  return card.commandContext?.map(
    (c) =>
      (c.audioWarning || c.anchorWarning) && (
        <p key={c.commandIndex} className={m.blockedNote}>
          {[c.audioWarning, c.anchorWarning].filter(Boolean).join(' ')}
        </p>
      ),
  );
}

/** 已处理卡片可回查明细。自动接受时也要让创作者看到配音提醒和撤销入口。 */
function CompactSettledCardRow({
  card,
  view,
  send,
}: {
  card: Card;
  view?: ReviewView;
  send: Send;
}) {
  const [open, setOpen] = useState(false);
  const described = describeCommands(card.commands, view, card.commandContext);
  const shortId = formatShortCardId(card.cardId);
  const summary = cardSummary(card, view);

  if (card.status === 'superseded' || card.status === 'withdrawn') {
    const reason = displayName(card.withdrawnReason);
    let headline: string = STATUS_LABELS[card.status];
    if (card.status === 'superseded' && card.supersededByCardId) {
      headline = `已被 ${formatShortCardId(card.supersededByCardId)} 取代`;
    }
    if (card.status === 'withdrawn' && reason) headline = `已撤回：${reason}`;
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
          <span className={m.compactSummary} title={`${headline} · ${summary}`}>
            {headline}
          </span>
          <code className={m.compactShortId} title={CARD_HINT}>
            {shortId}
          </code>
          <span className={m.chevron} aria-hidden="true">
            <Icon icon={ArrowRight01Icon} size={11} />
          </span>
        </Button>
        {open && (
          <div className={m.invalidatedDetail}>
            <div className={m.invalidatedSummary}>原提案：{summary}</div>
            {card.undoReason && <div className={m.cmdSubDetail}>{card.undoReason}</div>}
            {(described.length > 0 || card.stagingScenePaths.length > 0) && (
              <CommandDetailBody described={described} card={card} />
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
        <span className={m.compactSummary} title={summary}>
          {summary}
        </span>
        <span className={m.chevron} aria-hidden="true">
          <Icon icon={ArrowRight01Icon} size={11} />
        </span>
      </Button>
      <div className={m.compactMetaBar}>
        <span className={m.compactMetaLeft}>
          {described.length > 0 && <span className={m.compactCount}>{described.length} 项</span>}
          {!(card.undoOfCardId && card.status === 'undone') && (
            <span className={m.compactStatus}>{STATUS_LABELS[card.status]}</span>
          )}
          <code className={m.compactShortId} title={CARD_HINT}>
            {shortId}
          </code>
        </span>
        {accepted && !card.undoOfCardId && (
          <span
            className={m.undo}
            title={card.undoBlockedReason && userError(card.undoBlockedReason)}
          >
            <Button
              size="xs"
              variant="ghost"
              disabled={!!card.undoBlockedReason}
              title={card.undoBlockedReason && userError(card.undoBlockedReason)}
              onClick={() =>
                void send({ type: 'review_card', cardId: card.cardId, action: 'undo' })
              }
            >
              撤销这张修改
            </Button>
          </span>
        )}
      </div>
      {card.undoReason && <div className={m.cmdSubDetail}>{card.undoReason}</div>}
      {accepted && <EditWarnings card={card} />}
      {open && (described.length > 0 || card.stagingScenePaths.length > 0) && (
        <CommandDetailBody described={described} card={card} />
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
  view,
  send,
}: {
  cards: readonly Card[];
  view?: ReviewView;
  send: Send;
}) {
  const [expanded, setExpanded] = useState(false);
  if (cards.length === 0) return null;

  const revisions = cards[0]?.status === 'superseded';
  const acceptedCount = cards.filter((c) => c.status === 'accepted').length;
  const rejectedCount = cards.length - acceptedCount;
  const totalCommands = cards.reduce((sum, c) => sum + c.commands.length, 0);

  let label: string;
  if (revisions) {
    label = `导演改了 ${cards.length} 版，这是最新一版`;
  } else if (cards.length === 1 && cards[0]) {
    const only = cards[0];
    const prefix = only.status === 'accepted' ? '已应用修改' : '已拒绝修改';
    label = `${prefix}：${cardSummary(only, view)}`;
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
        {!revisions && (
          <span
            className={m.compactIcon}
            data-status={acceptedCount > 0 ? 'accepted' : 'rejected'}
            aria-hidden="true"
          >
            <Icon icon={acceptedCount > 0 ? Tick02Icon : Cancel01Icon} size={12} />
          </span>
        )}
        <span className={m.settledLabel}>{label}</span>
        {!revisions && totalCommands > 0 && (
          <span className={m.compactCount}>共 {totalCommands} 处变更</span>
        )}
        <span className={m.chevron} aria-hidden="true">
          <Icon icon={ArrowRight01Icon} size={12} />
        </span>
      </Button>
      {expanded && (
        <div className={m.settledList}>
          {cards.map((card) => (
            <CompactSettledCardRow key={card.cardId} card={card} view={view} send={send} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * 修改提案卡：
 * - 待审阅 / 定稿锁拦截：以瘦身卡片呈现（短 ID、摘要与状态同行，变更明细可展开，原始命令和暂存路径仅在技术详情中显示，保留试看、调参与审批）；
 * - 已接受 / 已拒绝 / 已被取代 / 已撤回：压为紧凑单行条目，默认不占聊天流版面，不显示审批按钮，点开可随时回查明细。
 */
export function ModificationCardView({
  card,
  send,
  previewId,
  view,
  batchAccepting = false,
  requiredId,
}: {
  card: Card;
  send: Send;
  previewId: string | undefined;
  view?: ReviewView;
  batchAccepting?: boolean;
  requiredId?: string | undefined;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const pending = card.status === 'pending';
  const blocked =
    card.status === 'blocked_by_lock' || (pending && !!(card.undoBlockedReason || card.planError));
  const preview = card.cardId === previewId;

  if (!pending && !blocked) {
    return <CompactSettledCardRow card={card} view={view} send={send} />;
  }

  const described = describeCommands(card.commands, view, card.commandContext);
  const groups = summarizeCommandGroups(described);
  const shortId = formatShortCardId(card.cardId);

  const badgeTone = blocked ? 'danger' : preview ? 'accent' : 'warning';
  const badgeText = card.planError
    ? '暂不可接受'
    : card.undoBlockedReason
      ? '暂不可撤销'
      : preview
        ? '正在试看'
        : STATUS_LABELS[card.status];

  const tune = (paramId: string, value: boolean | string | number) =>
    void send(tuneCard(card, paramId, value));

  return (
    <article className={m.card} data-status={card.status} data-preview={preview || undefined}>
      <header className={m.head}>
        <span className={m.headTitle}>
          <Icon icon={blocked ? AlertCircleIcon : SparklesIcon} size={13} />
          <strong className={m.summary}>{cardSummary(card, view)}</strong>
        </span>
        <span className={m.headMeta}>
          <code className={m.shortId} title={CARD_HINT}>
            {shortId}
          </code>
          <Badge tone={badgeTone}>{badgeText}</Badge>
        </span>
      </header>

      {!!card.plan?.dependsOn.length && (
        <span className={m.cmdSubDetail}>
          依赖 {card.plan.dependsOn.map(formatShortCardId).join('、')}
        </span>
      )}
      {blocked && (
        <p className={m.blockedNote}>
          <Icon icon={AlertCircleIcon} size={13} />
          <span>
            {userError(
              card.planError ?? card.undoBlockedReason ?? '请先解锁涉及的片段或元素，再接受修改。',
            )}
          </span>
        </p>
      )}
      {card.undoReason && <div className={m.cmdSubDetail}>{card.undoReason}</div>}
      <EditWarnings card={card} />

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
          {detailsOpen && <CommandDetailBody described={described} card={card} />}
        </div>
      )}

      {card.tunableParams.length > 0 && (
        <fieldset disabled={!pending && !blocked} className={m.params}>
          {card.tunableParams.map((p, i) => {
            const label = displayName(p.label) || `参数 ${i + 1}`;
            return (
              <div key={p.id} className={m.param}>
                <span>{label}</span>
                {p.kind === 'slider' ? (
                  <>
                    <output>{p.value}</output>
                    <Slider
                      aria-label={label}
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
                    aria-label={label}
                    checked={p.value}
                    disabled={!pending && !blocked}
                    onChange={(v) => tune(p.id, v)}
                  />
                ) : (
                  <Select
                    aria-label={label}
                    value={p.value}
                    disabled={!pending && !blocked}
                    options={p.options.map((value, index) => ({
                      value,
                      label: optionLabel(
                        p.fieldPath.at(-1),
                        value,
                        index,
                        view,
                        card.commands[p.commandIndex],
                      ),
                    }))}
                    onChange={(v) => tune(p.id, v)}
                  />
                )}
              </div>
            );
          })}
        </fieldset>
      )}

      <div className={m.actions}>
        <Button
          size="sm"
          variant="subtle"
          className={preview ? m.previewActive : undefined}
          disabled={blocked || !!card.previewBlockedReason}
          title={card.previewBlockedReason}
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
          disabled={(!requiredId && blocked) || batchAccepting}
          onClick={() => {
            if (!requiredId)
              return void send({
                type: 'review_card',
                cardId: card.cardId,
                action: 'accept',
                reviewVersion: card.reviewVersion,
              });
            const target = document.getElementById('plan-member-' + requiredId);
            target?.focus();
            target?.scrollIntoView({ block: 'nearest' });
          }}
        >
          {requiredId ? '需先接受 ' + formatShortCardId(requiredId) : '接受'}
        </Button>
      </div>
    </article>
  );
}

import { Select, Slider, Switch } from '../../../shared/ui';
import type { Card } from '../review/card-responses';
import type { CommandPresentation } from '../review/describe-command';
import { displayName, optionLabel, type ReviewView } from '../review/review-labels';
import m from './ModificationCardView.module.css';

export const STATUS_LABELS = {
  pending: '待审阅',
  blocked_by_lock: '涉及已定稿内容',
  accepted: '已接受',
  undone: '已撤销',
  rejected: '已拒绝',
  superseded: '已被取代',
  withdrawn: '已撤回',
} as const;

export const CARD_HINT = '修改卡编号，可以在对话里提到它';

export function summarizeCommandGroups(items: readonly CommandPresentation[]) {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item.group, (counts.get(item.group) ?? 0) + 1);
  }
  return [...counts.entries()].map(([label, count]) => ({ label, count }));
}

export function CommandDetailBody({
  described,
  card,
}: {
  described: readonly CommandPresentation[];
  card: Card;
}) {
  return (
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
  );
}

export function EditWarnings({ card }: { card: Card }) {
  return card.commandContext?.map(
    (c) =>
      (c.audioWarning || c.anchorWarning) && (
        <p key={c.commandIndex} className={m.blockedNote}>
          {[c.audioWarning, c.anchorWarning].filter(Boolean).join(' ')}
        </p>
      ),
  );
}

export function ModificationParamsFieldset({
  card,
  view,
  disabled,
  onTune,
}: {
  card: Card;
  view?: ReviewView;
  disabled: boolean;
  onTune: (paramId: string, value: boolean | string | number) => void;
}) {
  if (card.tunableParams.length === 0) return null;
  return (
    <fieldset disabled={disabled} className={m.params}>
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
                  disabled={disabled}
                  onChange={(v) => onTune(p.id, v)}
                />
              </>
            ) : p.kind === 'toggle' ? (
              <Switch
                aria-label={label}
                checked={p.value}
                disabled={disabled}
                onChange={(v) => onTune(p.id, v)}
              />
            ) : (
              <Select
                aria-label={label}
                value={p.value}
                disabled={disabled}
                options={p.options.map((value, index) => ({
                  value,
                  label: optionLabel({
                    field: p.fieldPath.at(-1),
                    value,
                    index,
                    view,
                    command: card.commands[p.commandIndex],
                  }),
                }))}
                onChange={(v) => onTune(p.id, v)}
              />
            )}
          </div>
        );
      })}
    </fieldset>
  );
}

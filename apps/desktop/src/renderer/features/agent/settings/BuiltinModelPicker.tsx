import { useId, useLayoutEffect, useState } from 'react';
import type { BuiltinProviderCatalog } from '@linetest/contracts';
import { Tick02Icon } from '@hugeicons/core-free-icons';
import { Button, Icon, TextField } from '../../../shared/ui';
import { usePopup } from '../../../shared/ui/usePopup';
import popup from '../../../shared/ui/Popup.module.css';
import p from './BuiltinPicker.module.css';

type ModelEntry = BuiltinProviderCatalog['providers'][number]['models'][number];

export function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    const thousands = Math.round(tokens / 1_000);
    return `${thousands}K`;
  }
  return tokens.toLocaleString('zh-CN');
}

/** 可搜索的内置模型选择器：支持按名称/ID 模糊过滤与“仅看图”筛选，展示能力徽标而非超长拼接文案。 */
export function BuiltinModelPicker({
  models,
  value,
  disabled,
  onChange,
}: {
  models: ModelEntry[];
  value: string;
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  const { open, setOpen, trigger, panel } = usePopup();
  const [query, setQuery] = useState('');
  const [visionOnly, setVisionOnly] = useState(false);
  const listId = useId();
  const current = models.find((m) => m.id === value);
  const hasVisionChoices = models.some((m) => m.supportsImages);
  const hasNonVisionChoices = models.some((m) => !m.supportsImages);
  const showVisionFilter = hasVisionChoices && hasNonVisionChoices && models.length > 4;

  const needle = query.trim().toLowerCase();
  const filtered = models.filter((m) => {
    if (visionOnly && !m.supportsImages) return false;
    if (!needle) return true;
    return `${m.name} ${m.id}`.toLowerCase().includes(needle);
  });

  useLayoutEffect(() => {
    if (open) panel.current?.querySelector('input')?.focus();
  }, [open, panel]);

  function choose(id: string) {
    onChange(id);
    setOpen(false);
    trigger.current?.focus();
  }

  return (
    <>
      <Button
        variant="subtle"
        ref={trigger}
        disabled={disabled}
        data-picker-trigger="true"
        className={p.pickerTrigger}
        aria-label="模型名称"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setQuery('');
          setVisionOnly(false);
          setOpen(!open);
        }}
      >
        <span className={p.pickerTriggerLabel}>{current ? current.name : value || '选择模型'}</span>
        <span className={p.pickerChevron} aria-hidden="true">
          ▾
        </span>
      </Button>
      {open && (
        <div
          ref={panel}
          className={`${popup.popup} ${p.pickerPanel}`}
          popover="manual"
          role="dialog"
          aria-label="选择模型"
          onKeyDown={(event) => {
            if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
              event.preventDefault();
              if (!event.nativeEvent.isComposing)
                event.currentTarget.querySelector<HTMLButtonElement>('[role="option"]')?.click();
            }
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            event.preventDefault();
            const items = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]'),
            );
            const index = items.findIndex((item) => item === document.activeElement);
            items[
              Math.max(0, Math.min(items.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))
            ]?.focus();
          }}
        >
          <div className={p.pickerSearchRow}>
            <TextField
              type="search"
              aria-label="搜索模型"
              placeholder="搜索模型名称或 ID"
              aria-controls={listId}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {showVisionFilter && (
              <Button
                type="button"
                variant="subtle"
                aria-pressed={visionOnly}
                className={p.pickerFilterChip}
                onClick={() => setVisionOnly((prev) => !prev)}
              >
                仅看图
              </Button>
            )}
          </div>
          <div id={listId} role="listbox" aria-label="模型名称" className={p.pickerScroll}>
            {filtered.map((m) => {
              const selected = m.id === value;
              return (
                <Button
                  key={m.id}
                  className={`${popup.item} ${p.pickerOption}`}
                  role="option"
                  aria-selected={selected}
                  onClick={() => choose(m.id)}
                >
                  <span className={p.pickerOptionBody}>
                    <span className={p.pickerOptionTitle}>{m.name}</span>
                    <span className={p.pickerOptionMeta}>
                      {m.name !== m.id && <span className={p.pickerOptionId}>{m.id}</span>}
                      {m.supportsImages && (
                        <span className={p.capabilityChip} data-tone="accent">
                          支持看图
                        </span>
                      )}
                      {m.reasoning && <span className={p.capabilityChip}>推理</span>}
                      <span className={p.capabilityChip}>
                        上下文 {formatContextWindow(m.contextWindow)}
                      </span>
                    </span>
                  </span>
                  {selected && (
                    <span className={p.pickerCheck} aria-hidden="true">
                      <Icon icon={Tick02Icon} size={14} />
                    </span>
                  )}
                </Button>
              );
            })}
            {!filtered.length && (
              <span role="status" className={p.pickerEmpty}>
                没有匹配的模型
              </span>
            )}
          </div>
        </div>
      )}
    </>
  );
}

import { useId, useLayoutEffect, useState } from 'react';
import type { BuiltinProviderCatalog } from '@linetest/contracts';
import { Tick02Icon } from '@hugeicons/core-free-icons';
import { Button, Icon, TextField } from '../../../shared/ui';
import { usePopup } from '../../../shared/ui/usePopup';
import popup from '../../../shared/ui/Popup.module.css';
import { customProvider } from './builtin/accounts';
import p from './BuiltinPicker.module.css';

const CUSTOM = { id: customProvider, name: '自定义兼容接口', group: 'custom' };
const priority = ['deepseek', 'openai', 'anthropic', 'google', 'gemini'];
function rank(id: string) {
  const index = priority.indexOf(id);
  return index < 0 ? priority.length : index;
}

/** 搜索只改变可选清单；按回车或点选后才切换凭据绑定的厂商。 */
export function BuiltinProviderPicker({
  providers,
  value,
  disabled,
  adding = false,
  onChange,
}: {
  providers: BuiltinProviderCatalog['providers'];
  value: string;
  disabled: boolean;
  adding?: boolean;
  onChange: (id: string) => void;
}) {
  const { open, setOpen, trigger, panel } = usePopup();
  const [query, setQuery] = useState('');
  const listId = useId();
  const all = [...providers.toSorted((a, b) => rank(a.id) - rank(b.id)), CUSTOM];
  const filtered = all.filter((item) =>
    (item.id + ' ' + item.name).toLowerCase().includes(query.trim().toLowerCase()),
  );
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
        className={p.pickerTrigger}
        aria-label={adding ? '添加厂商' : '模型厂商'}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setQuery('');
          setOpen(!open);
        }}
      >
        <span className={p.pickerTriggerLabel}>
          {adding ? '添加厂商' : (all.find((item) => item.id === value)?.name ?? value)}
        </span>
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
          aria-label="选择模型厂商"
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
              aria-label="搜索厂商"
              placeholder="搜索厂商名称或 ID"
              aria-controls={listId}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div id={listId} role="listbox" aria-label="模型厂商" className={p.pickerScroll}>
            {(['domestic', 'international', 'custom'] as const).map((group) => {
              const items = filtered.filter((item) => item.group === group);
              if (!items.length) return null;
              const label = {
                domestic: '国内厂商',
                international: '海外厂商',
                custom: '自定义接口',
              }[group];
              return (
                <div key={group} role="group" aria-label={label}>
                  {group !== 'custom' && <strong className={p.pickerGroupLabel}>{label}</strong>}
                  {items.map((item) => {
                    const selected = item.id === value;
                    return (
                      <Button
                        key={item.id}
                        className={`${popup.item} ${p.pickerOption}`}
                        role="option"
                        aria-selected={selected}
                        onClick={() => choose(item.id)}
                      >
                        <span className={p.pickerOptionTitle}>
                          {adding && item.id === customProvider ? '添加自定义兼容接口' : item.name}
                        </span>
                        {selected && (
                          <span className={p.pickerCheck} aria-hidden="true">
                            <Icon icon={Tick02Icon} size={14} />
                          </span>
                        )}
                      </Button>
                    );
                  })}
                </div>
              );
            })}
            {!filtered.length && (
              <span role="status" className={p.pickerEmpty}>
                没有匹配的厂商
              </span>
            )}
          </div>
        </div>
      )}
    </>
  );
}

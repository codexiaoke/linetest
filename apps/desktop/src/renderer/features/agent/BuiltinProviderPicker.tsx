import { useId, useLayoutEffect, useState } from 'react';
import type { BuiltinProviderCatalog } from '@linetest/contracts';
import { Button, TextField } from '../../shared/ui';
import { usePopup } from '../../shared/ui/usePopup';
import popup from '../../shared/ui/Popup.module.css';

const CUSTOM = { id: 'openai_compatible', name: '自定义 OpenAI 兼容接口', group: 'custom' };

/** 搜索只改变可选清单；按回车或点选后才切换凭据绑定的厂商。 */
export function BuiltinProviderPicker({
  providers,
  value,
  disabled,
  onChange,
}: {
  providers: BuiltinProviderCatalog['providers'];
  value: string;
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  const { open, setOpen, trigger, panel } = usePopup();
  const [query, setQuery] = useState('');
  const listId = useId();
  const all = [...providers, CUSTOM];
  const filtered = all.filter((p) =>
    (p.id + ' ' + p.name).toLowerCase().includes(query.trim().toLowerCase()),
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
        aria-label="模型厂商"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setQuery('');
          setOpen(!open);
        }}
      >
        {all.find((p) => p.id === value)?.name ?? '选择厂商'} ▾
      </Button>
      {open && (
        <div
          ref={panel}
          className={popup.popup}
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
          <TextField
            type="search"
            aria-label="搜索厂商"
            placeholder="搜索厂商"
            aria-controls={listId}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div id={listId} role="listbox" aria-label="模型厂商">
            {(['domestic', 'international', 'custom'] as const).map((group) => {
              const items = filtered.filter((p) => p.group === group);
              if (!items.length) return null;
              const label = {
                domestic: '国内厂商',
                international: '海外厂商',
                custom: '自定义接口',
              }[group];
              return (
                <div key={group} role="group" aria-label={label}>
                  {group !== 'custom' && <strong>{label}</strong>}
                  {items.map((p) => (
                    <Button
                      key={p.id}
                      className={popup.item}
                      role="option"
                      aria-selected={p.id === value}
                      onClick={() => choose(p.id)}
                    >
                      {p.name}
                    </Button>
                  ))}
                </div>
              );
            })}
          </div>
          {!filtered.length && <span role="status">没有匹配的厂商</span>}
        </div>
      )}
    </>
  );
}

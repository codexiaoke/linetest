import { useId, useLayoutEffect, useState, type RefObject } from 'react';
import { ArrowDown01Icon, Tick02Icon } from '@hugeicons/core-free-icons';
import { Button } from './controls/Button';
import { Icon } from './primitives/Icon';
import { usePopup } from './usePopup';
import { nextOptionIndex } from './keyboard';
import s from './Select.module.css';
import popup from './Popup.module.css';

interface Option {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

interface Props {
  'aria-label': string;
  triggerLabel?: string;
  options: readonly Option[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  name?: string;
  disabled?: boolean;
  required?: boolean;
}

function SelectListbox({
  id,
  label,
  panel,
  options,
  enabled,
  selected,
  active,
  onClose,
  onHover,
  onChoose,
}: {
  id: string;
  label: string;
  panel: RefObject<HTMLDivElement | null>;
  options: readonly Option[];
  enabled: readonly Option[];
  selected: string;
  active: string;
  onClose: () => void;
  onHover: (value: string) => void;
  onChoose: (option: Option) => void;
}) {
  return (
    <>
      <div
        className={popup.backdrop}
        data-popup-backdrop=""
        aria-hidden="true"
        onPointerDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
      />
      <div
        ref={panel}
        id={id}
        role="listbox"
        aria-label={label}
        popover="manual"
        className={popup.popup}
        // 嵌入字段标签时，选项点击不能再由 label 转发给刚收起的触发器。
        onClick={(e) => e.preventDefault()}
      >
        {options.map((o) => (
          <div
            role="option"
            key={o.value}
            id={o.disabled ? undefined : id + '-' + enabled.indexOf(o)}
            aria-selected={o.value === selected}
            aria-disabled={o.disabled}
            data-active={!o.disabled && o.value === active}
            data-value={o.value}
            className={popup.item}
            onPointerMove={() => !o.disabled && onHover(o.value)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onChoose(o)}
          >
            {o.description ? (
              <span>
                {o.label}
                <small className={s.description}>{o.description}</small>
              </span>
            ) : (
              o.label
            )}
            {o.value === selected && (
              <span className={s.check}>
                <Icon icon={Tick02Icon} size={13} />
              </span>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

/** 展开时方向键只移动高亮，确认后才提交宿主值。表单字段只序列化已确认的选项。 */
export function Select({
  options,
  triggerLabel,
  value,
  defaultValue = '',
  onChange,
  name,
  disabled,
  required,
  'aria-label': label,
}: Props) {
  const { open, setOpen, trigger, panel } = usePopup();
  const [local, setLocal] = useState(defaultValue);
  const [active, setActive] = useState('');
  const selected = value ?? local;
  const enabled = options.filter((o) => !o.disabled);
  const index = enabled.findIndex((o) => o.value === active);
  const id = useId();
  const opened = open && !disabled;

  function show(last = false) {
    setActive(
      enabled.find((o) => o.value === selected)?.value ??
        (last ? enabled.at(-1) : enabled[0])?.value ??
        '',
    );
    setOpen(true);
  }

  function choose(option: Option | undefined) {
    if (!option || option.disabled) return;
    setOpen(false);
    trigger.current?.focus();
    if (value === undefined) setLocal(option.value);
    onChange?.(option.value);
  }

  useLayoutEffect(() => {
    if (disabled) setOpen(false);
    if (opened) document.getElementById(id + '-' + index)?.scrollIntoView({ block: 'nearest' });
  }, [opened, index, id, disabled, setOpen]);

  return (
    <>
      <Button
        ref={trigger}
        className={s.trigger}
        variant="subtle"
        role="combobox"
        aria-label={label}
        title={label}
        aria-expanded={opened}
        aria-controls={opened ? id : undefined}
        aria-required={required}
        aria-activedescendant={opened && index >= 0 ? id + '-' + index : undefined}
        disabled={disabled}
        data-value={selected}
        onClick={() => (opened ? setOpen(false) : show())}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && opened) {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
            return;
          }
          if (e.key === 'Tab') {
            setOpen(false);
            return;
          }
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            if (opened) choose(enabled[index]);
            else show();
            return;
          }
          const next = nextOptionIndex({
            key: e.key,
            index,
            count: enabled.length,
            axis: 'vertical',
            wrap: false,
          });
          if (next === undefined) return;
          e.preventDefault();
          if (!opened && e.key !== 'Home' && e.key !== 'End') {
            show(e.key === 'ArrowUp');
            return;
          }
          setOpen(true);
          setActive(enabled[next]?.value ?? '');
        }}
      >
        <span>{triggerLabel ?? options.find((o) => o.value === selected)?.label ?? '请选择'}</span>
        <Icon icon={ArrowDown01Icon} size={12} />
      </Button>
      {name && <input type="hidden" name={name} value={selected} disabled={disabled} />}
      {opened && (
        <SelectListbox
          id={id}
          label={label}
          panel={panel}
          options={options}
          enabled={enabled}
          selected={selected}
          active={active}
          onClose={() => setOpen(false)}
          onHover={setActive}
          onChoose={choose}
        />
      )}
    </>
  );
}

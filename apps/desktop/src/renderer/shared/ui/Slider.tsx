import { useRef, type PointerEvent } from 'react';
import s from './Slider.module.css';
interface Props {
  'aria-label': string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (value: number) => void;
  disabled?: boolean;
}
/** 拖动跨过一个步长就提交新值，试看与缩放实时响应；显示值跟随调用方。 */
export function Slider({ min, max, step, value, onChange, disabled, 'aria-label': label }: Props) {
  const track = useRef<HTMLSpanElement>(null);
  const lastSent = useRef(value);
  const snap = (v: number) =>
    Math.min(
      max,
      Math.max(min, Number((min + Math.round((v - min) / step) * step).toPrecision(14))),
    );
  function updateFromPointer(e: PointerEvent<HTMLDivElement>) {
    const bounds = track.current?.getBoundingClientRect();
    if (disabled || !bounds?.width) return;
    const next = snap(min + ((max - min) * (e.clientX - bounds.left)) / bounds.width);
    if (next !== lastSent.current) {
      lastSent.current = next;
      onChange(next);
    }
  }
  return (
    <div
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-disabled={disabled}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      className={s.slider}
      onPointerDown={(e) => {
        if (disabled || e.button !== 0 || !e.isPrimary) return;
        e.currentTarget.focus();
        e.currentTarget.setPointerCapture(e.pointerId);
        lastSent.current = value;
        updateFromPointer(e);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) updateFromPointer(e);
      }}
      onPointerUp={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        updateFromPointer(e);
        e.currentTarget.releasePointerCapture(e.pointerId);
      }}
      onKeyDown={(e) => {
        if (disabled) return;
        const keys: Record<string, number> = {
          ArrowLeft: value - step,
          ArrowDown: value - step,
          ArrowRight: value + step,
          ArrowUp: value + step,
          Home: min,
          End: max,
        };
        const next = keys[e.key];
        if (next === undefined) return;
        e.preventDefault();
        const normalized = snap(next);
        if (normalized !== value) onChange(normalized);
      }}
    >
      <span ref={track} className={s.track}>
        <span
          className={s.fill}
          style={{ width: (max > min ? ((value - min) * 100) / (max - min) : 0) + '%' }}
        >
          <i />
        </span>
      </span>
    </div>
  );
}

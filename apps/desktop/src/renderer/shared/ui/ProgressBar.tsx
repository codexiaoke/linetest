import s from './ProgressBar.module.css';
/** 宿主任务进度取 0 到 1，辅助技术读取百分数。 */
export function ProgressBar({ value, label }: { value: number; label: string }) {
  const percent = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <div
      className={s.track}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
    >
      <span style={{ width: percent + '%' }} />
    </div>
  );
}

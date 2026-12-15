import type { UiTheme, WorkbenchSnapshot } from '@linetest/contracts';
import {
  CheckmarkCircle02Icon,
  ComputerIcon,
  Moon02Icon,
  Sun03Icon,
} from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../../shared/ui';
import a from './AppearanceSettings.module.css';

const THEME_CARDS: readonly {
  value: UiTheme;
  label: string;
  icon: typeof Moon02Icon;
}[] = [
  { value: 'dark', label: '深色', icon: Moon02Icon },
  { value: 'light', label: '浅色', icon: Sun03Icon },
  { value: 'system', label: '跟随系统', icon: ComputerIcon },
];

function ThemeMiniPreview({ mode }: { mode: 'dark' | 'light' }) {
  return (
    <span className={a.miniApp} data-theme={mode} aria-hidden="true">
      <span className={a.miniTop}>
        <i />
        <i />
        <i />
      </span>
      <span className={a.miniBody}>
        <span className={a.miniRail}>
          <i />
          <i />
          <i />
        </span>
        <span className={a.miniCanvas} />
        <span className={a.miniTimeline}>
          <span />
          <span />
        </span>
        <span className={a.miniSide}>
          <i />
          <i />
        </span>
      </span>
    </span>
  );
}

/** 微缩预览独立着色，只改变工作台外观，不涉及成片画面主题。 */
export function AppearanceSettings({
  theme,
  choice,
  saving,
  onChange,
}: {
  theme: WorkbenchSnapshot['uiTheme'];
  choice: UiTheme | undefined;
  saving: boolean;
  onChange: (theme: UiTheme) => void;
}) {
  return (
    <div className={a.themeGrid} role="group" aria-label="外观">
      {THEME_CARDS.map((card) => (
        <Button
          key={card.value}
          className={a.themeCard}
          aria-pressed={(choice ?? theme) === card.value}
          disabled={saving}
          onClick={() => onChange(card.value)}
        >
          <span className={a.activeMark} aria-hidden="true">
            <Icon icon={CheckmarkCircle02Icon} size={17} />
          </span>
          <span className={a.themeThumb} aria-hidden="true">
            {card.value === 'system' ? (
              <span className={a.splitThumb}>
                <ThemeMiniPreview mode="dark" />
                <ThemeMiniPreview mode="light" />
              </span>
            ) : (
              <ThemeMiniPreview mode={card.value} />
            )}
          </span>
          <span className={a.themeTitle}>
            <Icon icon={card.icon} size={15} />
            <strong>{card.label}</strong>
          </span>
        </Button>
      ))}
    </div>
  );
}

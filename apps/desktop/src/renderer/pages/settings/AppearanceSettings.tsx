import type { UiTheme, WorkbenchSnapshot } from '@linetest/contracts';
import {
  CheckmarkCircle02Icon,
  ComputerIcon,
  Moon02Icon,
  Shield01Icon,
  Sun03Icon,
} from '@hugeicons/core-free-icons';
import { Badge, Button, Icon } from '../../shared/ui';
import s from './SettingsPage.module.css';
import a from './AppearanceSettings.module.css';

const THEME_CARDS: readonly {
  value: UiTheme;
  label: string;
  icon: typeof Moon02Icon;
}[] = [
  { value: 'dark', label: '暗黑科技', icon: Moon02Icon },
  { value: 'light', label: '白天明亮', icon: Sun03Icon },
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

/** 微缩预览独立着色，状态标签始终展示宿主快照中的实际界面外观。 */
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
    <div className={s.stack}>
      <div className={a.themeGrid} role="group" aria-label="工作台外观">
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
      <div className={s.card}>
        <div className={s.summaryRow}>
          <div className={s.headingWithIcon}>
            <span className={s.iconTile}>
              <Icon icon={Shield01Icon} size={18} />
            </span>
            <div>
              <strong>界面主题与成片画面严格隔离</strong>
              <p className={s.cardDesc}>
                切换工作台明暗外观只改变软件界面。预览画布与导出 MP4 的成片色彩由作品主题决定。
              </p>
            </div>
          </div>
          <Badge tone="accent">当前外观 · {theme === 'dark' ? '暗黑科技' : '白天明亮'}</Badge>
        </div>
      </div>
    </div>
  );
}

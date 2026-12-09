import { useState } from 'react';
import { Navigate, useParams, useNavigate } from 'react-router';
import type { UiTheme, WorkbenchSnapshot } from '@linetest/contracts';
import {
  AiChat02Icon,
  ArrowLeft01Icon,
  KeyboardIcon,
  Mic01Icon,
  PaintBoardIcon,
  PuzzleIcon,
  Settings02Icon,
} from '@hugeicons/core-free-icons';
import type { Send } from '../../shared/model';
import { Button, Icon } from '../../shared/ui';
import { AgentPanel } from '../../features/agent';
import { AppearanceSettings } from './AppearanceSettings';
import { ExportSettings } from './ExportSettings';
import { GeneralSettings } from './GeneralSettings';
import { PluginSettings, settingsPlugins } from './PluginSettings';
import { SpeechProfileSettings } from './SpeechProfileSettings';
import s from './SettingsPage.module.css';

const SECTIONS = [
  {
    id: 'appearance',
    label: '外观主题',
    icon: PaintBoardIcon,
  },
  {
    id: 'general',
    label: '常规与更新',
    icon: Settings02Icon,
  },
  {
    id: 'agent',
    label: '智能体通道',
    icon: AiChat02Icon,
  },
  {
    id: 'export',
    label: '导出与快捷键',
    icon: KeyboardIcon,
  },
  {
    id: 'speech',
    label: '语音配置',
    icon: Mic01Icon,
  },
  {
    id: 'plugins',
    label: '扩展插件',
    icon: PuzzleIcon,
  },
] as const;

/** 分区直接映射内存路径，偏好写入均经固定宿主命令。 */
export function SettingsPage({
  snapshot,
  send,
  onBack,
}: {
  snapshot: WorkbenchSnapshot;
  send: Send;
  onBack: () => void;
}) {
  const { tab } = useParams();
  const navigate = useNavigate();
  // 宿主只下发实际生效的明暗外观。本次打开设置后，记录宿主确认过的选择。
  const [themeChoice, setThemeChoice] = useState<UiTheme>();
  const [savingTheme, setSavingTheme] = useState(false);
  const current = SECTIONS.find((item) => item.id === tab);
  if (!current) return <Navigate to="../appearance" relative="path" replace />;

  const plugins = settingsPlugins(snapshot.plugins);
  const enabledPlugins = plugins.filter((plugin) => plugin.enabled).length;
  const navCounts = { speech: snapshot.speechProfiles.length, plugins: enabledPlugins };

  async function changeTheme(theme: UiTheme) {
    if (savingTheme) return;
    setSavingTheme(true);
    try {
      if (await send({ type: 'set_ui_theme', uiTheme: theme })) setThemeChoice(theme);
    } finally {
      setSavingTheme(false);
    }
  }

  return (
    <section className={s.settings} aria-label="设置">
      <aside className={s.sidebar}>
        <div className={s.sidebarTop}>
          <Button className={s.backBtn} onClick={onBack}>
            <Icon icon={ArrowLeft01Icon} size={14} />
            {snapshot.view.status === 'empty' ? '返回首页' : '返回工作台'}
          </Button>
        </div>
        <nav className={s.nav} aria-label="设置分区">
          <span className={s.navGroup}>设置</span>
          {SECTIONS.map((item) => {
            const count = item.id === 'speech' || item.id === 'plugins' ? navCounts[item.id] : 0;
            const hasUpdate = item.id === 'general' && snapshot.updateState.status === 'available';
            return (
              <Button
                key={item.id}
                className={s.navItem}
                aria-current={item.id === current.id ? 'page' : undefined}
                aria-description={hasUpdate ? '有新版本可下载' : undefined}
                onClick={() => void navigate('../' + item.id, { relative: 'path' })}
              >
                <Icon icon={item.icon} size={17} />
                <span>{item.label}</span>
                {count > 0 && (
                  <span className={s.navCount} aria-hidden="true">
                    {count}
                  </span>
                )}
                {hasUpdate && <span className={s.navUpdate} aria-hidden="true" />}
              </Button>
            );
          })}
        </nav>
      </aside>
      <div className={s.main}>
        <div className={s.dragStrip} aria-hidden="true" />
        <div key={current.id} className={s.scroll}>
          <div className={s.content} aria-labelledby="settings-section">
            <header className={s.sectionHead}>
              <h2 id="settings-section">{current.label}</h2>
            </header>
            {tab === 'appearance' && (
              <AppearanceSettings
                theme={snapshot.uiTheme}
                choice={themeChoice}
                saving={savingTheme}
                onChange={(theme) => void changeTheme(theme)}
              />
            )}
            {tab === 'general' && <GeneralSettings snapshot={snapshot} send={send} />}
            {tab === 'agent' && (
              <div className={s.agentHost}>
                <AgentPanel mode="settings" snapshot={snapshot} send={send} />
              </div>
            )}
            {tab === 'export' && <ExportSettings ffmpegPath={snapshot.ffmpegPath} send={send} />}
            {tab === 'speech' && (
              <SpeechProfileSettings
                profiles={snapshot.speechProfiles}
                activeProfileId={snapshot.activeSpeechProfileId}
                send={send}
              />
            )}
            {tab === 'plugins' && (
              <PluginSettings plugins={plugins} enabledCount={enabledPlugins} send={send} />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

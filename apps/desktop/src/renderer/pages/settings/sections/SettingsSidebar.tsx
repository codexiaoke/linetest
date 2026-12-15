import type { WorkbenchSnapshot } from '@linetest/contracts';
import {
  AiChat02Icon,
  ArrowLeft01Icon,
  AudioWave01Icon,
  KeyboardIcon,
  Mic01Icon,
  PuzzleIcon,
  Settings02Icon,
} from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../../shared/ui';
import s from '../SettingsPage.module.css';

export const SETTINGS_SECTIONS = [
  { id: 'general', label: '通用', icon: Settings02Icon },
  { id: 'agent', label: 'AI 导演', icon: AiChat02Icon },
  { id: 'speech', label: '配音', icon: Mic01Icon },
  { id: 'recognition', label: '语音识别', icon: AudioWave01Icon },
  { id: 'plugins', label: '扩展能力', icon: PuzzleIcon },
  { id: 'shortcuts', label: '快捷键', icon: KeyboardIcon },
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
export type SettingsSectionId = SettingsSection['id'];

export const LEGACY_TAB_REDIRECTS: Record<string, string> = {
  appearance: '../general',
  export: '../shortcuts',
};

/** 左侧设置导航栏：返回按钮、分区切换与角标/更新圆点。 */
export function SettingsSidebar({
  currentId,
  snapshot,
  enabledPlugins,
  onBack,
  onSelectSection,
}: {
  currentId: SettingsSectionId;
  snapshot: WorkbenchSnapshot;
  enabledPlugins: number;
  onBack: () => void;
  onSelectSection: (id: SettingsSectionId) => void;
}) {
  const navCounts = { speech: snapshot.speechProfiles.length, plugins: enabledPlugins };
  return (
    <aside className={s.sidebar}>
      <div className={s.sidebarTop}>
        <Button className={s.backBtn} onClick={onBack}>
          <Icon icon={ArrowLeft01Icon} size={14} />
          {snapshot.view.status === 'empty' ? '返回首页' : '返回工作台'}
        </Button>
      </div>
      <nav className={s.nav} aria-label="设置分区">
        <span className={s.navGroup}>设置</span>
        {SETTINGS_SECTIONS.map((item) => {
          const count = item.id === 'speech' || item.id === 'plugins' ? navCounts[item.id] : 0;
          const hasUpdate = item.id === 'general' && snapshot.updateState.status === 'available';
          return (
            <Button
              key={item.id}
              className={s.navItem}
              aria-current={item.id === currentId ? 'page' : undefined}
              aria-description={hasUpdate ? '有新版本可下载' : undefined}
              onClick={() => onSelectSection(item.id)}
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
  );
}

/** AI 导演页顶部的三步创作就绪状态指示条。 */
export function AgentReadinessBar({
  snapshot,
  currentId,
  onSelectSection,
}: {
  snapshot: WorkbenchSnapshot;
  currentId: SettingsSectionId;
  onSelectSection: (id: SettingsSectionId) => void;
}) {
  const cloudAsr = snapshot.plugins.find((plugin) => plugin.id === 'openai_speech');
  const directorReady =
    Boolean(snapshot.builtinDirector?.apiKeyConfigured) ||
    snapshot.session.connection.status === 'ready' ||
    (snapshot.agentAvailability ?? []).some((item) => item.status === 'ready');
  const speechReady = snapshot.speechProfiles.length > 0;
  const recognitionReady =
    snapshot.speechRecognition.driver === 'mcp'
      ? Boolean(snapshot.speechRecognition.command.trim())
      : Boolean(cloudAsr?.hasSecret);
  const steps = [
    {
      id: 'agent' as const,
      step: '1',
      label: 'AI 导演',
      ready: directorReady,
      status: directorReady ? '已就绪' : '需配置',
    },
    {
      id: 'speech' as const,
      step: '2',
      label: '配音音色',
      ready: speechReady,
      status: speechReady ? `已配 ${snapshot.speechProfiles.length} 个` : '可选',
    },
    {
      id: 'recognition' as const,
      step: '3',
      label: '语音识别',
      ready: recognitionReady,
      status: recognitionReady ? '已就绪' : '可选',
    },
  ];
  return (
    <nav className={s.readinessBar} aria-label="创作就绪状态">
      {steps.map((item) => (
        <Button
          key={item.id}
          variant="subtle"
          className={s.readinessStep}
          data-ready={item.ready || undefined}
          aria-current={item.id === currentId ? 'step' : undefined}
          onClick={() => onSelectSection(item.id)}
        >
          <span className={s.readinessNum}>{item.step}</span>
          <span className={s.readinessCopy}>
            <strong>{item.label}</strong>
            <small>{item.status}</small>
          </span>
        </Button>
      ))}
    </nav>
  );
}

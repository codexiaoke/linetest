import { useState } from 'react';
import { Navigate, useParams, useNavigate } from 'react-router';
import type { UiTheme, WorkbenchSnapshot } from '@linetest/contracts';
import {
  AiChat02Icon,
  ArrowLeft01Icon,
  AudioWave01Icon,
  KeyboardIcon,
  Mic01Icon,
  PuzzleIcon,
  Settings02Icon,
} from '@hugeicons/core-free-icons';
import type { Send } from '../../shared/model';
import { Button, Icon } from '../../shared/ui';
import { AgentPanel } from '../../features/agent';
import { ExportSettings } from './ExportSettings';
import { GeneralSettings } from './GeneralSettings';
import { PluginSettings, settingsPlugins } from './PluginSettings';
import { SpeechProfileSettings } from './SpeechProfileSettings';
import { SpeechRecognitionSettings } from './SpeechRecognitionSettings';
import s from './SettingsPage.module.css';

const SECTIONS = [
  { id: 'general', label: '通用', icon: Settings02Icon },
  { id: 'agent', label: 'AI 导演', icon: AiChat02Icon },
  { id: 'speech', label: '配音', icon: Mic01Icon },
  { id: 'recognition', label: '语音识别', icon: AudioWave01Icon },
  { id: 'plugins', label: '扩展能力', icon: PuzzleIcon },
  { id: 'shortcuts', label: '快捷键', icon: KeyboardIcon },
] as const;

const LEGACY_TAB_REDIRECTS: Record<string, string> = {
  appearance: '../general',
  export: '../shortcuts',
};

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

  const legacyTarget = tab ? LEGACY_TAB_REDIRECTS[tab] : undefined;
  if (legacyTarget) return <Navigate to={legacyTarget} relative="path" replace />;
  const current = SECTIONS.find((item) => item.id === tab);
  if (!current) return <Navigate to="../general" relative="path" replace />;

  const plugins = settingsPlugins(snapshot.plugins);
  const enabledPlugins = plugins.filter((plugin) => plugin.enabled).length;
  const navCounts = { speech: snapshot.speechProfiles.length, plugins: enabledPlugins };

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
  const readinessSteps = [
    {
      id: 'agent',
      step: '1',
      label: 'AI 导演',
      ready: directorReady,
      status: directorReady ? '已就绪' : '需配置',
    },
    {
      id: 'speech',
      step: '2',
      label: '配音音色',
      ready: speechReady,
      status: speechReady ? `已配 ${snapshot.speechProfiles.length} 个` : '可选',
    },
    {
      id: 'recognition',
      step: '3',
      label: '语音识别',
      ready: recognitionReady,
      status: recognitionReady ? '已就绪' : '可选',
    },
  ] as const;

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
            {tab === 'general' && (
              <GeneralSettings
                snapshot={snapshot}
                themeChoice={themeChoice}
                savingTheme={savingTheme}
                onChangeTheme={(theme) => void changeTheme(theme)}
                send={send}
              />
            )}
            {tab === 'agent' && (
              <div className={s.agentHost}>
                <nav className={s.readinessBar} aria-label="创作就绪状态">
                  {readinessSteps.map((item) => (
                    <Button
                      key={item.id}
                      variant="subtle"
                      className={s.readinessStep}
                      data-ready={item.ready || undefined}
                      aria-current={item.id === current.id ? 'step' : undefined}
                      onClick={() => void navigate('../' + item.id, { relative: 'path' })}
                    >
                      <span className={s.readinessNum}>{item.step}</span>
                      <span className={s.readinessCopy}>
                        <strong>{item.label}</strong>
                        <small>{item.status}</small>
                      </span>
                    </Button>
                  ))}
                </nav>
                <AgentPanel mode="settings" snapshot={snapshot} send={send} />
              </div>
            )}
            {tab === 'speech' && (
              <SpeechProfileSettings
                profiles={snapshot.speechProfiles}
                activeProfileId={snapshot.activeSpeechProfileId}
                migrationWarning={snapshot.speechMigrationWarning}
                send={send}
              />
            )}
            {tab === 'recognition' && (
              <SpeechRecognitionSettings
                recognition={snapshot.speechRecognition}
                cloud={snapshot.plugins.find((plugin) => plugin.id === 'openai_speech')}
                send={send}
              />
            )}
            {tab === 'plugins' && (
              <PluginSettings
                plugins={plugins}
                migrationWarning={snapshot.speechMigrationWarning}
                onOpenRecognitionSettings={() =>
                  void navigate('../recognition', { relative: 'path' })
                }
                onOpenSpeechSettings={() => void navigate('../speech', { relative: 'path' })}
                send={send}
              />
            )}
            {tab === 'shortcuts' && <ExportSettings />}
          </div>
        </div>
      </div>
    </section>
  );
}

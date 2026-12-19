import { useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import type { UiTheme, WorkbenchSnapshot } from '@linetest/contracts';
import { AgentPanel } from '../../features/agent';
import type { Send } from '../../shared/model';
import { GeneralSettings } from './GeneralSettings';
import { ExportSettings } from './sections/ExportSettings';
import { PluginSettings, settingsPlugins } from './sections/PluginSettings';
import {
  AgentReadinessBar,
  LEGACY_TAB_REDIRECTS,
  SETTINGS_SECTIONS,
  SettingsSidebar,
  type SettingsSectionId,
} from './sections/SettingsSidebar';
import s from './SettingsPage.module.css';
import { SpeechProfileSettings } from './SpeechProfileSettings';
import { SpeechRecognitionSettings } from './SpeechRecognitionSettings';

function SettingsSectionContent({
  sectionId,
  snapshot,
  plugins,
  themeChoice,
  savingTheme,
  onChangeTheme,
  onSelectSection,
  send,
}: {
  sectionId: SettingsSectionId;
  snapshot: WorkbenchSnapshot;
  plugins: WorkbenchSnapshot['plugins'];
  themeChoice: UiTheme | undefined;
  savingTheme: boolean;
  onChangeTheme: (theme: UiTheme) => void;
  onSelectSection: (id: SettingsSectionId) => void;
  send: Send;
}) {
  switch (sectionId) {
    case 'general':
      return (
        <GeneralSettings
          snapshot={snapshot}
          themeChoice={themeChoice}
          savingTheme={savingTheme}
          onChangeTheme={onChangeTheme}
          send={send}
        />
      );
    case 'agent':
      return (
        <div className={s.agentHost}>
          <AgentReadinessBar
            snapshot={snapshot}
            currentId={sectionId}
            onSelectSection={onSelectSection}
          />
          <AgentPanel mode="settings" snapshot={snapshot} send={send} />
        </div>
      );
    case 'speech':
      return (
        <SpeechProfileSettings
          localModels={snapshot.localModels}
          preflightCompute={snapshot.preflight.compute}
          builtinProviders={snapshot.builtinProviders}
          profiles={snapshot.speechProfiles}
          activeProfileId={snapshot.activeSpeechProfileId}
          migrationWarning={snapshot.speechMigrationWarning}
          send={send}
        />
      );
    case 'recognition':
      return (
        <SpeechRecognitionSettings
          localModels={snapshot.localModels}
          preflightCompute={snapshot.preflight.compute}
          builtinProviders={snapshot.builtinProviders}
          recognition={snapshot.speechRecognition}
          cloud={snapshot.plugins.find((plugin) => plugin.id === 'openai_speech')}
          send={send}
        />
      );
    case 'plugins':
      return (
        <PluginSettings
          plugins={plugins}
          migrationWarning={snapshot.speechMigrationWarning}
          onOpenRecognitionSettings={() => onSelectSection('recognition')}
          onOpenSpeechSettings={() => onSelectSection('speech')}
          send={send}
        />
      );
    case 'shortcuts':
      return <ExportSettings />;
  }
}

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
  const current = SETTINGS_SECTIONS.find((item) => item.id === tab);
  if (!current) return <Navigate to="../general" relative="path" replace />;

  const plugins = settingsPlugins(snapshot.plugins);
  const enabledPlugins = plugins.filter((plugin) => plugin.enabled).length;
  // 设置页只记住最后选中的分区，不为每次切换追加一条内存历史。
  const selectSection = (id: SettingsSectionId) =>
    void navigate('../' + id, { relative: 'path', replace: true });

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
      <SettingsSidebar
        currentId={current.id}
        snapshot={snapshot}
        enabledPlugins={enabledPlugins}
        onBack={onBack}
        onSelectSection={selectSection}
      />
      <div className={s.main}>
        <div className={s.dragStrip} aria-hidden="true" />
        <div key={current.id} className={s.scroll}>
          <div className={s.content} aria-labelledby="settings-section">
            <header className={s.sectionHead}>
              <h2 id="settings-section">{current.label}</h2>
            </header>
            <SettingsSectionContent
              sectionId={current.id}
              snapshot={snapshot}
              plugins={plugins}
              themeChoice={themeChoice}
              savingTheme={savingTheme}
              onChangeTheme={(theme) => void changeTheme(theme)}
              onSelectSection={selectSection}
              send={send}
            />
          </div>
        </div>
      </div>
    </section>
  );
}

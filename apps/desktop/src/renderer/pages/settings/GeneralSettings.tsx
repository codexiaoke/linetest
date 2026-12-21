import { useState } from 'react';
import type {
  DesktopNotificationPrefs,
  DesktopPrefs,
  UiTheme,
  WorkbenchSnapshot,
} from '@linetest/contracts';
import type { Send } from '../../shared/model';
import { Button, Disclosure, Switch } from '../../shared/ui';
import { AnalysisCacheRow } from './sections/AnalysisCacheRow';
import { AppearanceSettings } from './sections/AppearanceSettings';
import { DirectorSkillsAdvanced, FfmpegAdvanced } from './sections/GeneralAdvancedPanels';
import { PreflightSummaryCard } from './sections/PreflightSummaryCard';
import { AdvancedUpdateSettings, UpdateSettings } from './sections/UpdateSettings';
import g from './GeneralSettings.module.css';
import s from './SettingsPage.module.css';

const NOTIFICATIONS = [
  { key: 'onDirectorEvent', label: 'AI 制作完成与确认' },
  { key: 'onExportDone', label: '视频导出完成' },
  { key: 'onUpdateAvailable', label: '发现新版本' },
] as const;

/** 通用设置页保留环境体检入口，低频技术项统一收纳至底部折叠区。 */
export function GeneralSettings({
  snapshot,
  themeChoice,
  savingTheme,
  onChangeTheme,
  send,
}: {
  snapshot: WorkbenchSnapshot;
  themeChoice: UiTheme | undefined;
  savingTheme: boolean;
  onChangeTheme: (theme: UiTheme) => void;
  send: Send;
}) {
  const { desktopPrefs, skillsState, appVersion, updateState, ffmpegPath, projectsDirectory } =
    snapshot;
  const [isSaving, setIsSaving] = useState(false);
  const [isChoosingDirectory, setIsChoosingDirectory] = useState(false);

  async function chooseProjectsDirectory() {
    if (isChoosingDirectory) return;
    setIsChoosingDirectory(true);
    try {
      await send({ type: 'choose_projects_directory' });
    } finally {
      setIsChoosingDirectory(false);
    }
  }

  async function savePreferences(next: DesktopPrefs) {
    // 写入整份桌面偏好，等待宿主确认后再允许下一次切换，避免覆盖并发变更。
    if (isSaving) return false;
    setIsSaving(true);
    try {
      return await send({ type: 'set_desktop_prefs', desktopPrefs: next });
    } finally {
      setIsSaving(false);
    }
  }

  function changeNotification(key: keyof DesktopNotificationPrefs, checked: boolean) {
    return savePreferences({
      ...desktopPrefs,
      notifications: { ...desktopPrefs.notifications, [key]: checked },
    });
  }

  return (
    <div className={s.stack}>
      <AppearanceSettings
        theme={snapshot.uiTheme}
        choice={themeChoice}
        saving={savingTheme}
        onChange={onChangeTheme}
      />
      <PreflightSummaryCard preflight={snapshot.preflight} send={send} />

      <section className={`${s.card} ${g.switchList}`} aria-label="窗口与提醒">
        <div className={g.preferenceRow}>
          <div className={g.preferenceMeta}>
            <span>作品库位置</span>
            <code className={g.preferencePath}>{projectsDirectory || '~/Movies/Linetest'}</code>
          </div>
          <Button
            variant="subtle"
            size="sm"
            disabled={isChoosingDirectory}
            onClick={chooseProjectsDirectory}
          >
            更改…
          </Button>
        </div>
        <AnalysisCacheRow bytes={snapshot.analysisCacheBytes} send={send} />
        <div className={g.preferenceRow}>
          <div className={g.preferenceMeta}>
            <span>使用系统代理</span>
            <span className={g.preferenceHint}>
              内置导演、云端语音、在线素材、模型下载和更新检查跟随系统代理设置。切换时可能中断正在进行的请求。
            </span>
          </div>
          <Switch
            aria-label="使用系统代理"
            checked={desktopPrefs.useSystemProxy}
            disabled={isSaving}
            onChange={(useSystemProxy) => savePreferences({ ...desktopPrefs, useSystemProxy })}
          />
        </div>
        <div className={g.preferenceRow}>
          <span>关闭主窗口时保留在菜单栏</span>
          <Switch
            aria-label="关闭主窗口时保留在菜单栏"
            checked={desktopPrefs.closeToTray}
            disabled={isSaving}
            onChange={(closeToTray) => savePreferences({ ...desktopPrefs, closeToTray })}
          />
        </div>
        <div className={g.preferenceRow}>
          <span>后台消息提醒</span>
          <Switch
            aria-label="后台消息提醒"
            checked={desktopPrefs.notifications.enabled}
            disabled={isSaving}
            onChange={(checked) => changeNotification('enabled', checked)}
          />
        </div>
        {NOTIFICATIONS.map(({ key, label }) => (
          <div
            key={key}
            className={`${g.preferenceRow} ${g.preferenceChild}`}
            data-muted={!desktopPrefs.notifications.enabled || undefined}
          >
            <span>{label}</span>
            <Switch
              aria-label={label}
              checked={desktopPrefs.notifications[key]}
              disabled={isSaving || !desktopPrefs.notifications.enabled}
              onChange={(checked) => changeNotification(key, checked)}
            />
          </div>
        ))}
      </section>

      <UpdateSettings
        appVersion={appVersion}
        state={updateState}
        preferences={desktopPrefs.updates}
        isSaving={isSaving}
        send={send}
        savePreferences={(patch) =>
          savePreferences({ ...desktopPrefs, updates: { ...desktopPrefs.updates, ...patch } })
        }
      />

      <div className={g.advancedWrap}>
        <Disclosure title="高级选项">
          <div className={g.advancedPanel}>
            <AdvancedUpdateSettings
              preferences={desktopPrefs.updates}
              isSaving={isSaving}
              savePreferences={(patch) =>
                savePreferences({
                  ...desktopPrefs,
                  updates: { ...desktopPrefs.updates, ...patch },
                })
              }
            />
            <div className={g.divider} />
            <FfmpegAdvanced ffmpegPath={ffmpegPath} send={send} />
            <div className={g.divider} />
            <DirectorSkillsAdvanced skills={skillsState} send={send} />
          </div>
        </Disclosure>
      </div>
    </div>
  );
}

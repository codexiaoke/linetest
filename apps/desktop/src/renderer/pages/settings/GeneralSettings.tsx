import { useState } from 'react';
import type {
  DesktopNotificationPrefs,
  DesktopPrefs,
  UiTheme,
  WorkbenchSnapshot,
} from '@linetest/contracts';
import { FolderOpenIcon, RefreshIcon } from '@hugeicons/core-free-icons';
import type { Send } from '../../shared/model';
import { Badge, Button, Disclosure, FieldLabel, Icon, Switch, TextField } from '../../shared/ui';
import { AnalysisCacheRow } from './AnalysisCacheRow';
import { AppearanceSettings } from './AppearanceSettings';
import { AdvancedUpdateSettings, UpdateSettings } from './UpdateSettings';
import g from './GeneralSettings.module.css';
import s from './SettingsPage.module.css';

const NOTIFICATIONS = [
  { key: 'onDirectorEvent', label: 'AI 制作完成与确认' },
  { key: 'onExportDone', label: '视频导出完成' },
  { key: 'onUpdateAvailable', label: '发现新版本' },
] as const;

function DirectorSkillsAdvanced({
  skills,
  send,
}: {
  skills: WorkbenchSnapshot['skillsState'];
  send: Send;
}) {
  const [isReloading, setIsReloading] = useState(false);
  const { overridesDir, overriddenTopics, customSkills, errors } = skills;
  const hasOverrides = overriddenTopics.length > 0 || customSkills.length > 0;

  async function reloadSkills() {
    if (isReloading) return;
    setIsReloading(true);
    try {
      await send({ type: 'reload_director_skills' });
    } finally {
      setIsReloading(false);
    }
  }

  return (
    <div className={g.advancedBlock}>
      <div className={`${s.summaryRow} ${g.statusBadges}`}>
        <span className={g.advancedLabel}>导演自定义技能</span>
        <Badge tone={hasOverrides ? 'accent' : 'default'}>
          {hasOverrides
            ? `已覆写 ${overriddenTopics.length} 项 / ${customSkills.length} 个自定义`
            : '内置默认'}
        </Badge>
      </div>
      <div className={g.directory}>
        <code>{overridesDir || '~/.linetest/skills/linetest-director'}</code>
      </div>
      {(overriddenTopics.length > 0 || customSkills.length > 0) && (
        <div className={`${g.tags} ${g.statusBadges}`}>
          {overriddenTopics.map((topic) => (
            <Badge key={`topic-${topic}`}>{topic}</Badge>
          ))}
          {customSkills.map((skill) => (
            <Badge key={`custom-${skill}`} tone="accent">
              {skill}
            </Badge>
          ))}
        </div>
      )}
      {errors.length > 0 && (
        <div className={g.notice} data-tone="warning" role="alert">
          <strong>部分导演技能或提示词未能加载。</strong>
          <ul>
            {errors.map((error, index) => (
              <li key={`${index}-${error}`}>{error}</li>
            ))}
          </ul>
        </div>
      )}
      <div className={g.actions}>
        <Button variant="subtle" size="sm" disabled={isReloading} onClick={reloadSkills}>
          <Icon icon={RefreshIcon} size={13} />
          {isReloading ? '重新加载中…' : '重新加载技能'}
        </Button>
        <Button variant="subtle" size="sm" onClick={() => send({ type: 'open_skills_directory' })}>
          <Icon icon={FolderOpenIcon} size={13} />
          打开技能目录
        </Button>
      </div>
    </div>
  );
}

function FfmpegAdvanced({ ffmpegPath, send }: { ffmpegPath: string | null; send: Send }) {
  return (
    <form
      key={ffmpegPath}
      className={g.advancedBlock}
      onSubmit={async (event) => {
        event.preventDefault();
        const value = new FormData(event.currentTarget).get('path');
        if (typeof value === 'string' && value.trim()) {
          await send({ type: 'set_ffmpeg_path', path: value.trim() });
        }
      }}
    >
      <div className={s.summaryRow}>
        <FieldLabel htmlFor="advanced-ffmpeg-path">自定义编码器 (FFmpeg)</FieldLabel>
        <Badge tone={ffmpegPath ? 'accent' : 'default'}>
          {ffmpegPath ? '已自定义' : '自动探测'}
        </Badge>
      </div>
      <div className={g.inlineInputRow}>
        <TextField
          id="advanced-ffmpeg-path"
          name="path"
          aria-label="自定义 FFmpeg 路径"
          defaultValue={ffmpegPath ?? ''}
          placeholder="/path/to/ffmpeg（留空自动探测）"
        />
        <Button type="submit" variant="subtle">
          保存
        </Button>
        {ffmpegPath && (
          <Button
            variant="subtle"
            onClick={(event) => {
              event.currentTarget.form?.reset();
              void send({ type: 'set_ffmpeg_path', path: null });
            }}
          >
            恢复自动
          </Button>
        )}
      </div>
    </form>
  );
}

/** 通用设置页：聚焦外观、托盘、通知与更新，低频技术项统一收纳至底部折叠区。 */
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

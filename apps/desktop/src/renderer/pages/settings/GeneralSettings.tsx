import { useState } from 'react';
import type {
  DesktopNotificationPrefs,
  DesktopPrefs,
  WorkbenchSnapshot,
} from '@linetest/contracts';
import { FolderOpenIcon, RefreshIcon } from '@hugeicons/core-free-icons';
import type { Send } from '../../shared/model';
import { Badge, Button, Icon, Switch } from '../../shared/ui';
import { UpdateSettings } from './UpdateSettings';
import g from './GeneralSettings.module.css';
import s from './SettingsPage.module.css';

const NOTIFICATIONS = [
  { key: 'onDirectorEvent', label: 'AI 导演提醒', detail: '待审修改卡、权限确认或制作完成' },
  { key: 'onExportDone', label: '成片导出提醒', detail: '导出完成或失败' },
  { key: 'onUpdateAvailable', label: '新版本提醒', detail: '检测到新版本时提醒' },
] as const;

function PreferenceSwitch({
  label,
  detail,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  detail: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className={g.preferenceRow}>
      <div>
        <span>{label}</span>
        <p className={s.cardDesc}>{detail}</p>
      </div>
      <Switch aria-label={label} checked={checked} disabled={disabled} onChange={onChange} />
    </div>
  );
}

function DirectorSkillsSettings({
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
    <section className={s.card} aria-labelledby="director-skills-title">
      <div className={`${s.summaryRow} ${g.statusBadges}`}>
        <h3 className={g.cardTitle} id="director-skills-title">
          导演技能热加载
        </h3>
        <Badge tone={hasOverrides ? 'accent' : 'default'}>
          {hasOverrides
            ? `已覆写 ${overriddenTopics.length} 项主题 / ${customSkills.length} 个自定义技能`
            : '使用内置默认指南'}
        </Badge>
      </div>
      <div className={g.directory}>
        <span>本机覆写目录</span>
        <code>{overridesDir || '~/.linetest/skills/linetest-video-director'}</code>
      </div>
      {overriddenTopics.length > 0 && (
        <div className={`${g.tags} ${g.statusBadges}`}>
          <span>已覆写主题</span>
          {overriddenTopics.map((topic) => (
            <Badge key={topic}>{topic}</Badge>
          ))}
        </div>
      )}
      {customSkills.length > 0 && (
        <div className={`${g.tags} ${g.statusBadges}`}>
          <span>自定义技能</span>
          {customSkills.map((skill) => (
            <Badge key={skill}>{skill}</Badge>
          ))}
        </div>
      )}
      {errors.length > 0 && (
        <div className={g.notice} data-tone="warning" role="alert">
          <strong>部分技能文件加载失败，异常文件已自动回退内置指南。</strong>
          <ul>
            {errors.map((error, index) => (
              <li key={`${index}-${error}`}>{error}</li>
            ))}
          </ul>
        </div>
      )}
      <div className={g.actions}>
        <Button variant="subtle" disabled={isReloading} onClick={reloadSkills}>
          <Icon icon={RefreshIcon} size={14} />
          {isReloading ? '正在重新加载…' : '重新加载技能'}
        </Button>
        <Button variant="subtle" onClick={() => send({ type: 'open_skills_directory' })}>
          <Icon icon={FolderOpenIcon} size={14} />
          打开技能目录
        </Button>
      </div>
    </section>
  );
}

/** 展示全局桌面偏好与宿主运行状态，持久化及系统操作统一经桌面 IPC。 */
export function GeneralSettings({ snapshot, send }: { snapshot: WorkbenchSnapshot; send: Send }) {
  const { desktopPrefs, skillsState, appVersion, updateState } = snapshot;
  const [isSaving, setIsSaving] = useState(false);

  async function savePreferences(next: DesktopPrefs) {
    // 写入的是整份偏好，等待宿主确认后再允许编辑，避免同一份快照上的写入相互覆盖。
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
      <section className={s.card} aria-labelledby="window-settings-title">
        <h3 className={g.cardTitle} id="window-settings-title">
          窗口与菜单栏托盘
        </h3>
        <PreferenceSwitch
          label="关闭主窗口时保留在顶部菜单栏"
          detail="点击红叉隐藏到菜单栏，按 ⌘Q 或在托盘菜单中彻底退出。"
          checked={desktopPrefs.closeToTray}
          disabled={isSaving}
          onChange={(closeToTray) => savePreferences({ ...desktopPrefs, closeToTray })}
        />
      </section>
      <section className={s.card} aria-labelledby="notification-settings-title">
        <h3 className={g.cardTitle} id="notification-settings-title">
          桌面通知
        </h3>
        <PreferenceSwitch
          label="后台桌面通知"
          detail="仅在窗口处于后台或最小化时发送系统通知，避免前台打扰。"
          checked={desktopPrefs.notifications.enabled}
          disabled={isSaving}
          onChange={(checked) => changeNotification('enabled', checked)}
        />
        <div className={g.notifications} role="group" aria-label="通知类型">
          {NOTIFICATIONS.map(({ key, label, detail }) => (
            <PreferenceSwitch
              key={key}
              label={label}
              detail={detail}
              checked={desktopPrefs.notifications[key]}
              disabled={isSaving || !desktopPrefs.notifications.enabled}
              onChange={(checked) => changeNotification(key, checked)}
            />
          ))}
        </div>
      </section>
      <DirectorSkillsSettings skills={skillsState} send={send} />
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
    </div>
  );
}

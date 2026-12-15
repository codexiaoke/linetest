import { useState, type FormEvent } from 'react';
import {
  SafeHttpsUrlSchema,
  UpdateChannelSchema,
  type AppUpdateState,
  type DesktopUpdatePrefs,
} from '@linetest/contracts';
import { Download01Icon, RefreshIcon } from '@hugeicons/core-free-icons';
import { userError, type Send } from '../../../shared/model';
import { Badge, Button, FieldLabel, Icon, Select, Switch, TextField } from '../../../shared/ui';
import g from '../GeneralSettings.module.css';
import s from '../SettingsPage.module.css';

const UPDATE_STATUS = {
  checking: { label: '检查中', tone: 'accent' },
  up_to_date: { label: '已是最新', tone: 'success' },
  available: { label: '有新版本', tone: 'accent' },
  error: { label: '检查失败', tone: 'danger' },
} as const;

const UPDATE_CHANNELS = [
  { value: 'stable', label: '稳定版' },
  { value: 'beta', label: '尝鲜版' },
];

/** 清洗发布说明中的常见 Markdown 标记，避免原始井号与星号直接暴露给普通用户。 */
function formatReleaseNotes(raw: string): string {
  return raw
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function AvailableUpdate({
  state,
  send,
}: {
  state: Extract<AppUpdateState, { status: 'available' }>;
  send: Send;
}) {
  const published = state.publishedAt ? new Date(state.publishedAt) : undefined;
  const date =
    published && Number.isFinite(published.getTime())
      ? published.toLocaleDateString('zh-CN', { dateStyle: 'medium' })
      : state.publishedAt;
  const notes = state.releaseNotes ? formatReleaseNotes(state.releaseNotes) : '';

  return (
    <div className={g.release}>
      <div className={g.releaseMeta}>
        <strong>v{state.latestVersion}</strong>
        {date && <span>{date}</span>}
      </div>
      {notes && <p className={`${s.cardDesc} ${g.releaseNotes}`}>{notes}</p>}
      <div className={g.actions}>
        <Button variant="primary" onClick={() => send({ type: 'open_update_download' })}>
          <Icon icon={Download01Icon} size={14} />
          前往下载新版本
        </Button>
      </div>
    </div>
  );
}

/** 面向日常用户的极简软件更新卡片；渠道与自定义源收归于高级选项。 */
export function UpdateSettings({
  appVersion,
  state,
  preferences,
  isSaving,
  send,
  savePreferences,
}: {
  appVersion: string;
  state: AppUpdateState;
  preferences: DesktopUpdatePrefs;
  isSaving: boolean;
  send: Send;
  savePreferences: (patch: Partial<DesktopUpdatePrefs>) => Promise<boolean>;
}) {
  const [isRequestingCheck, setIsRequestingCheck] = useState(false);
  const isChecking = state.status === 'checking' || isRequestingCheck;
  const statusKey = isChecking ? 'checking' : state.status;
  const statusBadge = statusKey === 'idle' ? undefined : UPDATE_STATUS[statusKey];

  async function checkForUpdates() {
    if (isChecking) return;
    setIsRequestingCheck(true);
    try {
      await send({ type: 'check_for_updates' });
    } finally {
      setIsRequestingCheck(false);
    }
  }

  return (
    <section className={s.card} aria-labelledby="software-update-title">
      <div className={s.summaryRow}>
        <div className={g.titleCluster} role="status">
          <h3 className={g.cardTitle} id="software-update-title">
            软件更新
          </h3>
          <span className={g.versionTag}>v{appVersion}</span>
          {statusBadge && (
            <Badge tone={statusBadge.tone}>
              {statusBadge.label}
              {!isChecking && state.status === 'available' && ` v${state.latestVersion}`}
            </Badge>
          )}
        </div>
        <Button variant="subtle" disabled={isChecking || isSaving} onClick={checkForUpdates}>
          <Icon icon={RefreshIcon} size={14} />
          {isChecking ? '检查中…' : '检查更新'}
        </Button>
      </div>
      <div className={g.preferenceRow}>
        <span>启动时自动检查更新</span>
        <Switch
          aria-label="启动时自动检查更新"
          checked={preferences.autoCheck}
          disabled={isSaving}
          onChange={(autoCheck) => savePreferences({ autoCheck })}
        />
      </div>
      {state.status === 'available' && <AvailableUpdate state={state} send={send} />}
      {state.status === 'error' && !isChecking && (
        <p className={g.notice} data-tone="danger" role="alert">
          {userError(state.message, '暂时无法检查更新。')}
        </p>
      )}
    </section>
  );
}

/** 更新渠道与自定义 HTTPS 更新源，收敛在通用页的高级选项内。 */
export function AdvancedUpdateSettings({
  preferences,
  isSaving,
  savePreferences,
}: {
  preferences: DesktopUpdatePrefs;
  isSaving: boolean;
  savePreferences: (patch: Partial<DesktopUpdatePrefs>) => Promise<boolean>;
}) {
  const [error, setError] = useState('');

  async function saveUrl(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSaving) return;
    const form = event.currentTarget;
    const field = new FormData(form).get('feedUrl');
    if (typeof field !== 'string') return;
    const parsed = SafeHttpsUrlSchema.nullable().safeParse(field.trim() || null);
    if (!parsed.success) {
      setError('请输入以 https:// 开头且不含账号密码的地址。');
      return;
    }
    setError('');
    if ((await savePreferences({ feedUrl: parsed.data })) && parsed.data === preferences.feedUrl) {
      form.reset();
    }
  }

  return (
    <div className={g.advancedBlock}>
      <div className={g.preferenceRow}>
        <span>更新渠道</span>
        <Select
          aria-label="更新渠道"
          value={preferences.channel}
          options={UPDATE_CHANNELS}
          disabled={isSaving}
          onChange={(value) => savePreferences({ channel: UpdateChannelSchema.parse(value) })}
        />
      </div>
      <form key={preferences.feedUrl} className={g.feedForm} noValidate onSubmit={saveUrl}>
        <FieldLabel htmlFor="updates-feed-url">自定义更新源</FieldLabel>
        <div className={g.inlineInputRow}>
          <TextField
            id="updates-feed-url"
            name="feedUrl"
            type="url"
            defaultValue={preferences.feedUrl ?? ''}
            placeholder="https://（留空使用官方更新源）"
            disabled={isSaving}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? 'updates-feed-error' : undefined}
            onChange={() => setError('')}
          />
          <Button type="submit" variant="subtle" disabled={isSaving}>
            保存
          </Button>
          {preferences.feedUrl && (
            <Button
              variant="subtle"
              disabled={isSaving}
              onClick={async (event) => {
                const form = event.currentTarget.form;
                setError('');
                if (await savePreferences({ feedUrl: null })) form?.reset();
              }}
            >
              恢复默认
            </Button>
          )}
        </div>
        {error && (
          <p className={g.fieldError} id="updates-feed-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </div>
  );
}

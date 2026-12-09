import { useState, type FormEvent } from 'react';
import {
  SafeHttpsUrlSchema,
  UpdateChannelSchema,
  type AppUpdateState,
  type DesktopUpdatePrefs,
} from '@linetest/contracts';
import { Download01Icon, RefreshIcon } from '@hugeicons/core-free-icons';
import type { Send } from '../../shared/model';
import { Badge, Button, FieldLabel, Icon, Select, Switch, TextField } from '../../shared/ui';
import g from './GeneralSettings.module.css';
import s from './SettingsPage.module.css';

const UPDATE_STATUS = {
  idle: { label: '空闲', tone: 'default' },
  checking: { label: '检查中', tone: 'accent' },
  up_to_date: { label: '已是最新', tone: 'success' },
  available: { label: '发现新版本', tone: 'accent' },
  error: { label: '检查失败', tone: 'danger' },
} as const satisfies Record<AppUpdateState['status'], { label: string; tone: string }>;

const UPDATE_CHANNELS = [
  { value: 'stable', label: '稳定版 (stable)' },
  { value: 'beta', label: '尝鲜版 (beta)' },
];

function UpdateFeedForm({
  feedUrl,
  isSaving,
  saveFeed,
}: {
  feedUrl: string | null;
  isSaving: boolean;
  saveFeed: (value: string | null) => Promise<boolean>;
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
      setError('请输入以 https:// 开头且不含账号或密码的更新源地址。');
      return;
    }
    setError('');
    if ((await saveFeed(parsed.data)) && parsed.data === feedUrl) form.reset();
  }

  return (
    <form className={g.feedForm} noValidate onSubmit={saveUrl}>
      <FieldLabel htmlFor="updates-feed-url">自定义更新源地址（可选）</FieldLabel>
      <TextField
        id="updates-feed-url"
        name="feedUrl"
        type="url"
        defaultValue={feedUrl ?? ''}
        placeholder="留空默认使用 GitHub Releases，或填写自建 R2 / HTTPS 更新源地址"
        disabled={isSaving}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? 'updates-feed-error' : undefined}
        onChange={() => setError('')}
      />
      {error && (
        <p className={g.fieldError} id="updates-feed-error" role="alert">
          {error}
        </p>
      )}
      <div className={g.actions}>
        <Button type="submit" variant="subtle" disabled={isSaving}>
          保存更新源
        </Button>
        <Button
          variant="subtle"
          disabled={isSaving}
          onClick={async (event) => {
            const form = event.currentTarget.form;
            setError('');
            if ((await saveFeed(null)) && feedUrl === null) form?.reset();
          }}
        >
          恢复默认
        </Button>
      </div>
    </form>
  );
}

function AvailableUpdate({
  state,
  send,
}: {
  state: Extract<AppUpdateState, { status: 'available' }>;
  send: Send;
}) {
  const source = state.source === 'github' ? 'GitHub Releases' : '自定义更新源';
  const published = state.publishedAt ? new Date(state.publishedAt) : undefined;
  const date =
    published && Number.isFinite(published.getTime())
      ? published.toLocaleDateString('zh-CN', { dateStyle: 'medium' })
      : state.publishedAt;

  return (
    <div className={g.release}>
      <div className={g.releaseMeta}>
        <strong>v{state.latestVersion}</strong>
        <span>{source}</span>
        {date && <span>发布于 {date}</span>}
      </div>
      {state.releaseNotes && (
        <p className={`${s.cardDesc} ${g.releaseNotes}`}>{state.releaseNotes}</p>
      )}
      {!state.canAutoInstall && (
        <p className={s.cardDesc}>当前版本尚未配置 Apple 签名公证，点击后将打开下载页手动更新。</p>
      )}
      <div className={g.actions}>
        <Button variant="primary" onClick={() => send({ type: 'open_update_download' })}>
          <Icon icon={Download01Icon} size={14} />
          前往下载新版本
        </Button>
      </div>
    </div>
  );
}

/** 更新状态来自宿主，更新源草稿仅在通过契约校验后提交。 */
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
  const status = UPDATE_STATUS[isChecking ? 'checking' : state.status];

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
        <h3 className={g.cardTitle} id="software-update-title">
          软件更新
        </h3>
        <div className={`${g.tags} ${g.statusBadges}`} role="status">
          <span>当前版本 v{appVersion}</span>
          <Badge tone={status.tone}>
            {status.label}
            {!isChecking && state.status === 'available' && ` v${state.latestVersion}`}
          </Badge>
        </div>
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
      <UpdateFeedForm
        key={preferences.feedUrl}
        feedUrl={preferences.feedUrl}
        isSaving={isSaving}
        saveFeed={(feedUrl) => savePreferences({ feedUrl })}
      />
      <div className={g.actions}>
        <Button variant="subtle" disabled={isChecking || isSaving} onClick={checkForUpdates}>
          <Icon icon={RefreshIcon} size={14} />
          {isChecking ? '正在检查更新…' : '立即检查更新'}
        </Button>
      </div>
      {state.status === 'available' && <AvailableUpdate state={state} send={send} />}
      {state.status === 'error' && !isChecking && (
        <p className={g.notice} data-tone="danger" role="alert">
          {state.message}
        </p>
      )}
    </section>
  );
}

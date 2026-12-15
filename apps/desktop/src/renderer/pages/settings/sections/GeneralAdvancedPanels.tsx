import { useState } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { FolderOpenIcon, RefreshIcon } from '@hugeicons/core-free-icons';
import type { Send } from '../../../shared/model';
import { Badge, Button, FieldLabel, Icon, TextField } from '../../../shared/ui';
import g from '../GeneralSettings.module.css';
import s from '../SettingsPage.module.css';

/** 导演自定义技能目录、覆盖状态与热重载操作，收纳在通用页高级选项内。 */
export function DirectorSkillsAdvanced({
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

/** 自定义 FFmpeg 编码器路径配置，留空或恢复默认时回退自动探测。 */
export function FfmpegAdvanced({ ffmpegPath, send }: { ffmpegPath: string | null; send: Send }) {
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

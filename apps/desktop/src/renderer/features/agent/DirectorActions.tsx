import { AiChat02Icon, ArrowRight01Icon, Tick02Icon } from '@hugeicons/core-free-icons';
import type { AgentPermissionMode } from '@linetest/contracts';
import type { Send } from '../../shared/model';
import { Button, Icon } from '../../shared/ui';
import {
  DIRECTOR_STYLE_PRESETS,
  PACKAGE_CAPTURE_PROMPT,
  type DirectorStylePreset,
} from './director-presets';
import s from './AgentPanel.module.css';

export const DIRECTOR_STARTERS = {
  topic: '想讲什么主题？也可以说说给谁看、想做多长…',
  script: '把讲稿或笔记贴在这里，可以补充想保留的重点…',
};

export function DirectorStart({
  mode,
  send,
  style,
  selectStyle,
  startDraft,
  submit,
  hasVideo,
  disabled,
}: {
  mode: AgentPermissionMode;
  send: Send;
  style: DirectorStylePreset | undefined;
  selectStyle: (style: DirectorStylePreset) => void;
  startDraft: (placeholder: string) => void;
  submit: (prompt: string) => void;
  hasVideo: boolean;
  disabled: boolean;
}) {
  const nextMode = mode === 'approval_required' ? 'auto' : 'approval_required';
  const modeLabel = {
    auto: '自动成片',
    approval_required: '逐卡审阅',
    auto_accept_edits: '自动接受编辑',
    full_access: '完全访问',
  }[mode];
  const modeAction =
    nextMode === 'auto'
      ? '切换为自动成片，自动接受未锁定修改卡并放行工作区常规操作'
      : '切换为逐卡审阅';

  return (
    <section className={s.directorStart} aria-label="视频导演">
      <div className={s.directorHead}>
        <span className={s.directorMark} aria-hidden="true">
          <Icon icon={AiChat02Icon} size={17} />
        </span>
        <h3>视频导演</h3>
        <Button
          size="xs"
          variant="subtle"
          className={s.directorMode}
          disabled={disabled}
          aria-label={`${modeLabel}，${modeAction}`}
          title={modeAction}
          onClick={() => void send({ type: 'set_agent_permission_mode', mode: nextMode })}
        >
          {modeLabel}
        </Button>
      </div>
      <div className={s.directorStyles} role="group" aria-label="成片风格">
        {DIRECTOR_STYLE_PRESETS.map((preset) => (
          <Button
            key={preset.label}
            className={s.styleChoice}
            size="xs"
            variant="subtle"
            aria-pressed={style === preset}
            onClick={() => selectStyle(preset)}
          >
            <span>{preset.label}</span>
            {style === preset && <Icon icon={Tick02Icon} size={11} />}
          </Button>
        ))}
      </div>
      <div className={s.directorEntries}>
        <Button
          className={s.directorEntry}
          disabled={disabled}
          onClick={() => startDraft(DIRECTOR_STARTERS.topic)}
        >
          从主题创作视频
          <Icon icon={ArrowRight01Icon} size={12} />
        </Button>
        <Button
          className={s.directorEntry}
          disabled={disabled}
          onClick={() => startDraft(DIRECTOR_STARTERS.script)}
        >
          把文稿 / 笔记做成视频
          <Icon icon={ArrowRight01Icon} size={12} />
        </Button>
        <Button
          className={s.directorEntry}
          disabled={disabled || !hasVideo}
          aria-describedby={hasVideo ? undefined : 'director-capture-hint'}
          onClick={() => submit(PACKAGE_CAPTURE_PROMPT)}
        >
          包装已导入的录屏演示
          <Icon icon={ArrowRight01Icon} size={12} />
        </Button>
        {!hasVideo && <small id="director-capture-hint">先导入视频或拍一段录屏</small>}
      </div>
    </section>
  );
}

export function DirectorSuggestions({
  suggestions,
  submit,
  disabled,
}: {
  suggestions: readonly { label: string; prompt: string }[];
  submit: (prompt: string) => void;
  disabled: boolean;
}) {
  if (!suggestions.length) return null;
  return (
    <section className={s.suggestions} aria-label="下一步建议">
      <h3>下一步</h3>
      <div className={s.suggestionList}>
        {suggestions.map(({ label, prompt }) => (
          <Button
            key={label}
            size="xs"
            variant="subtle"
            className={s.suggestionChip}
            disabled={disabled}
            onClick={() => submit(prompt)}
          >
            {label}
          </Button>
        ))}
      </div>
    </section>
  );
}

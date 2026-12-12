import { ArrowRight01Icon, Tick02Icon } from '@hugeicons/core-free-icons';
import type {
  AgentPermissionMode,
  AssetRecord,
  PromptReference,
  WorkbenchSnapshot,
} from '@linetest/contracts';
import type { Send } from '../../shared/model';
import { Button, Icon } from '../../shared/ui';
import {
  DIRECTOR_STYLE_PRESETS,
  getAssetSuggestions,
  type DirectorStylePreset,
} from './director-presets';
import s from './AgentPanel.module.css';

const DIRECTOR_STARTERS = [
  ['旅行 Vlog', '我想把旅行拍的素材剪成一条 Vlog。'],
  ['口播精剪', '我录了一段口播，帮我剪干净。'],
  ['产品介绍', '我想做一条产品介绍视频。'],
  ['知识讲解', '我想做一条知识讲解视频，主题是：'],
  ['录屏演示', '我录了一段软件操作，想做成演示视频。'],
  ['竖屏短视频', '我想做一条竖屏短视频，发到抖音和小红书。'],
] as const;

export function DirectorStart({
  mode,
  send,
  style,
  selectStyle,
  startDraft,
  submit,
  assets,
  analysis,
  capturing,
  disabled,
}: {
  mode: AgentPermissionMode;
  send: Send;
  style: DirectorStylePreset | undefined;
  selectStyle: (style: DirectorStylePreset) => void;
  startDraft: (text: string) => void;
  submit: (prompt: string, references: PromptReference[]) => void;
  assets: readonly AssetRecord[];
  analysis: WorkbenchSnapshot['assetAnalysis'];
  capturing: boolean;
  disabled: boolean;
}) {
  const suggestions = assets.length ? getAssetSuggestions(assets, analysis) : undefined;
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
      <div className={s.directorEntries}>
        <h3>{suggestions ? '素材已经在素材库里了，想怎么剪？' : '想做一条什么样的视频？'}</h3>
        {suggestions ? (
          <>
            {suggestions.map(({ prompt, references }) => (
              <Button
                key={prompt}
                className={s.directorEntry}
                disabled={disabled}
                onClick={() => submit(prompt, references)}
              >
                {prompt}
                <Icon icon={ArrowRight01Icon} size={12} />
              </Button>
            ))}
            {!suggestions.length && (
              <small role="status">素材正在分析，好了之后导演能更准确地理解内容。</small>
            )}
          </>
        ) : (
          <>
            <div className={s.topics}>
              {DIRECTOR_STARTERS.map(([label, text]) => (
                <Button
                  key={label}
                  size="xs"
                  variant="subtle"
                  disabled={capturing}
                  onClick={() => startDraft(text)}
                >
                  {label}
                </Button>
              ))}
            </div>
            <small>素材在电脑里？直接说出来，导演会请你选文件。</small>
          </>
        )}
      </div>
      <div className={s.directorHead}>
        <h4>成片风格</h4>
        <Button
          size="xs"
          variant="subtle"
          className={s.directorMode}
          disabled={capturing}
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
            title={prompt}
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

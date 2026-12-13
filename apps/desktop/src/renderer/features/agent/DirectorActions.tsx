import { useState } from 'react';
import { ArrowDown01Icon, ArrowRight01Icon, SparklesIcon } from '@hugeicons/core-free-icons';
import type { AssetRecord, PromptReference, WorkbenchSnapshot } from '@linetest/contracts';
import { Button, Icon, Select } from '../../shared/ui';
import {
  DIRECTOR_STYLE_PRESETS,
  getAssetSuggestions,
  type DirectorStylePreset,
} from './director-presets';
import s from './AgentPanel.module.css';

const DIRECTOR_STARTERS = [
  ['旅行 Vlog', '我想把旅行拍的素材剪成一条 Vlog。'],
  ['口播精剪', '我录了一段口播，帮我剪干净。'],
  ['软件演示', '我想演示一个软件怎么用，可以给你截图或录屏。'],
  ['知识讲解', '我想做一条知识讲解视频，主题是：'],
  ['产品介绍', '我想做一条产品介绍视频。'],
  ['竖屏短视频', '我想做一条竖屏短视频，发到抖音和小红书。'],
] as const;

export function DirectorStart({
  startDraft,
  submit,
  assets,
  analysis,
  capturing,
  disabled,
}: {
  startDraft: (text: string) => void;
  submit: (prompt: string, references: PromptReference[]) => void;
  assets: readonly AssetRecord[];
  analysis: WorkbenchSnapshot['assetAnalysis'];
  capturing: boolean;
  disabled: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const suggestions = assets.length ? getAssetSuggestions(assets, analysis) : undefined;
  const topics = expanded ? DIRECTOR_STARTERS : DIRECTOR_STARTERS.slice(0, 4);

  return (
    <section className={s.directorStart} aria-label="视频导演">
      <span className={s.directorMark}>
        <Icon icon={SparklesIcon} size={22} />
      </span>
      <h3>{suggestions ? '素材已经在素材库里了，想怎么剪？' : '会说话，就会做视频'}</h3>
      {suggestions ? (
        <>
          {suggestions.length > 0 && (
            <ul className={s.directorEntries}>
              {suggestions.map(({ prompt, references }) => (
                <li key={prompt}>
                  <Button disabled={disabled} onClick={() => submit(prompt, references)}>
                    {prompt}
                    <Icon icon={ArrowRight01Icon} size={14} />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {!suggestions.length && (
            <small role="status">素材正在分析，好了之后导演能更准确地理解内容。</small>
          )}
        </>
      ) : (
        <>
          <p>
            说说你想做什么，<span>素材在电脑里导演会请你选。</span>
          </p>
          <div className={s.topics}>
            {topics.map(([label, text]) => (
              <Button
                key={label}
                variant="subtle"
                disabled={capturing}
                onClick={() => startDraft(text)}
              >
                {label}
              </Button>
            ))}
            {!expanded && (
              <Button onClick={() => setExpanded(true)}>
                更多
                <Icon icon={ArrowDown01Icon} size={12} />
              </Button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

const STYLE_OPTIONS = [
  { value: '', label: '自动', description: '导演按内容决定' },
  ...DIRECTOR_STYLE_PRESETS.map(({ label }) => ({ value: label, label })),
];

/** 预设只作为发送上下文，选回自动时不再附加风格。 */
export function DirectorStylePicker({
  style,
  selectStyle,
}: {
  style: DirectorStylePreset | undefined;
  selectStyle: (style: DirectorStylePreset | undefined) => void;
}) {
  const label = '风格：' + (style?.label ?? '自动');
  return (
    <div className={s.stylePicker}>
      <Select
        aria-label={label}
        triggerLabel={label}
        options={STYLE_OPTIONS}
        value={style?.label ?? ''}
        onChange={(value) =>
          selectStyle(DIRECTOR_STYLE_PRESETS.find((preset) => preset.label === value))
        }
      />
    </div>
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

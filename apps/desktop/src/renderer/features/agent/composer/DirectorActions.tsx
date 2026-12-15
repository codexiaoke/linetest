import { useState } from 'react';
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  FolderOpenIcon,
  SparklesIcon,
} from '@hugeicons/core-free-icons';
import type { AssetRecord, PromptReference, WorkbenchSnapshot } from '@linetest/contracts';
import { Button, Icon, Select } from '../../../shared/ui';
import { getAssetSuggestions, styleKitPrompt } from './director-presets';
import s from './DirectorActions.module.css';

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
  focusedStudio = false,
  onImportMedia,
}: {
  startDraft: (text: string) => void;
  submit: (prompt: string, references: PromptReference[]) => void;
  assets: readonly AssetRecord[];
  analysis: WorkbenchSnapshot['assetAnalysis'];
  capturing: boolean;
  disabled: boolean;
  focusedStudio?: boolean;
  onImportMedia?: (() => void) | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const suggestions = assets.length ? getAssetSuggestions(assets, analysis) : undefined;
  const topics = expanded ? DIRECTOR_STARTERS : DIRECTOR_STARTERS.slice(0, 4);

  return (
    <section
      className={s.directorStart}
      data-focused-studio={focusedStudio || undefined}
      aria-label="视频导演"
    >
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
            说说你想做什么，或直接把视频、照片拖进下方输入框。
            <span>素材在电脑里也可以随时让导演帮你挑。</span>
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
          {onImportMedia && (
            <Button
              size="sm"
              variant="subtle"
              className={s.studioImportBtn}
              disabled={capturing}
              onClick={onImportMedia}
            >
              <Icon icon={FolderOpenIcon} size={14} />
              导入本地视频或图片素材
            </Button>
          )}
        </>
      )}
    </section>
  );
}

/** 风格选择只填入本轮草稿，不另存一份作品风格或直接提交修改。 */
export function DirectorStylePicker({
  styleKits,
  suggest,
}: {
  styleKits: WorkbenchSnapshot['templates']['styleKits'];
  suggest: (prompt: string) => void;
}) {
  if (!styleKits.length) return null;
  return (
    <div>
      <Select
        aria-label="成片风格"
        triggerLabel="成片风格"
        value=""
        options={styleKits.map((kit) => ({
          value: kit.id,
          label: kit.name,
          description: kit.tagline,
        }))}
        onChange={(id) => {
          const kit = styleKits.find((item) => item.id === id);
          if (kit) suggest(styleKitPrompt(kit));
        }}
      />
    </div>
  );
}

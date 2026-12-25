import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildMentionOptions,
  detectCommandTrigger,
  filterSkills,
  mergeComposerSkills,
} from '../composer/composer-skills';
import { extractEditorState } from '../composer/inline-skill-dom';
import { ComposerAttachmentStrip, UserMessageTags } from '../composer/ComposerAttachmentStrip';
import { ComposerCommandPalette } from '../composer/ComposerCommandPalette';
import { ComposerPlusMenu } from '../composer/ComposerPlusMenu';
import { SkillGalleryPopover } from '../composer/SkillGalleryPopover';
import { fixture } from '../../../shared/testing';
import { installReactDomShim, restoreReactDomShim } from '../../../shared/testing/mini-dom';

afterEach(() => restoreReactDomShim());

describe('ComposerMenus', () => {
  it('准确识别输入框中的 / 技能与 @ 引用触发位置', () => {
    expect(detectCommandTrigger('/', 1)).toEqual({
      mode: 'skill',
      symbol: '/',
      query: '',
      start: 0,
      end: 1,
    });
    expect(detectCommandTrigger('/vlog', 5)).toEqual({
      mode: 'skill',
      symbol: '/',
      query: 'vlog',
      start: 0,
      end: 5,
    });
    expect(detectCommandTrigger('$front', 6)).toEqual({
      mode: 'skill',
      symbol: '$',
      query: 'front',
      start: 0,
      end: 6,
    });
    expect(detectCommandTrigger('请帮我剪 @第一幕', 9)).toEqual({
      mode: 'mention',
      symbol: '@',
      query: '第一幕',
      start: 5,
      end: 9,
    });
    expect(detectCommandTrigger('¥ego', 4)).toEqual({
      mode: 'skill',
      symbol: '$',
      query: 'ego',
      start: 0,
      end: 4,
    });
    expect(detectCommandTrigger('先用￥ego-browser', 14)).toEqual({
      mode: 'skill',
      symbol: '$',
      query: 'ego-browser',
      start: 2,
      end: 14,
    });
    expect(detectCommandTrigger('先用$ego', 6)).toEqual({
      mode: 'skill',
      symbol: '$',
      query: 'ego',
      start: 2,
      end: 6,
    });
    expect(detectCommandTrigger('预算 ¥100', 7)).toBeNull();
    expect(detectCommandTrigger('价格￥99', 5)).toBeNull();
    expect(detectCommandTrigger('售价 $50', 6)).toBeNull();
    expect(detectCommandTrigger('foo$bar', 7)).toBeNull();
    expect(detectCommandTrigger('https://example.com/a', 21)).toBeNull();
  });

  it('extractEditorState 保留句中与句尾内联技能可读文本，句首技能不重复混入正文', () => {
    installReactDomShim();
    const skillNode = (skillId: string, skillLabel: string) => {
      const span = document.createElement('span');
      Object.assign(span, { dataset: { skillId, skillLabel } });
      return span;
    };
    const rootWith = (nodes: Node[]) => {
      const root = document.createElement('div');
      Object.assign(root, { dataset: {} });
      for (const node of nodes) root.appendChild(node);
      return root;
    };

    const model = document.createElement('span');
    Object.assign(model, {
      dataset: { modelId: 'builtin:account/chat', modelLabel: 'DeepSeek Chat' },
    });
    expect(
      extractEditorState(
        rootWith([document.createTextNode('让 '), model, document.createTextNode(' 写独白')]),
      ),
    ).toEqual({
      text: '让 @DeepSeek Chat 写独白',
      model: { id: 'builtin:account/chat', label: 'DeepSeek Chat', at: 2 },
      skillIds: [],
    });

    const leading = extractEditorState(
      rootWith([
        skillNode('acp:$ego-browser', 'ego-browser'),
        document.createTextNode(' 看看这个视频'),
      ]),
    );
    expect(leading).toEqual({ text: ' 看看这个视频', skillIds: ['acp:$ego-browser'] });

    const inline = extractEditorState(
      rootWith([
        document.createTextNode('先用 '),
        skillNode('acp:$ego-browser', 'ego-browser'),
        document.createTextNode(' 去看一下风格'),
      ]),
    );
    expect(inline).toEqual({
      text: '先用 $ego-browser 去看一下风格',
      skillIds: ['acp:$ego-browser'],
    });

    const trailing = extractEditorState(
      rootWith([document.createTextNode('帮我调用 '), skillNode('vlog', '旅行 Vlog')]),
    );
    expect(trailing).toEqual({ text: '帮我调用 旅行 Vlog', skillIds: ['vlog'] });
  });

  it('支持技能模糊筛选、分组渲染及附件与气泡标签渲染', () => {
    const skills = mergeComposerSkills(
      [
        { id: 'vlog', label: '旅行 Vlog', description: '实拍踩点剪辑', category: 'genre' as const },
        {
          id: 'portrait',
          label: '9:16 竖屏重排',
          description: '横屏转竖屏构图',
          category: 'capability' as const,
        },
        {
          id: 'my-style',
          label: '我的片头',
          description: '自定义模板',
          category: 'custom' as const,
        },
      ],
      [
        {
          name: '$app-69312da8e4dc81919370cb86fd172b6c:adobe-cleanup-audio',
          description: '音频降噪',
        },
        { name: '$frontend-ui-copy', description: 'UI 文案润色技能' },
        { name: 'compact', description: '压缩会话上下文' },
      ],
    );
    expect(filterSkills(skills, 'vlog').map((s) => s.id)).toEqual(['vlog']);
    expect(filterSkills(skills, '竖屏').map((s) => s.id)).toEqual(['portrait']);
    expect(filterSkills(skills, 'frontend').map((s) => s.id)).toEqual(['acp:$frontend-ui-copy']);
    // `$` 仅列出真实 `$` 技能（排除 `/compact`），且本地技能排在 `$app-` 连接器前、App 技能去除长哈希前缀
    const dollarSkills = filterSkills(skills, '', '$');
    expect(dollarSkills.map((s) => s.label)).toEqual(['frontend-ui-copy', 'adobe-cleanup-audio']);
    expect(dollarSkills[1]?.id).toBe(
      'acp:$app-69312da8e4dc81919370cb86fd172b6c:adobe-cleanup-audio',
    );

    const paletteHtml = renderToStaticMarkup(
      <ComposerCommandPalette
        mode="skill"
        query=""
        skills={skills}
        selectedSkillIds={['vlog']}
        acpAgentName="Codex"
        mentions={[]}
        activeIndex={0}
        onHoverIndex={() => {}}
        onSelectSkill={() => {}}
        onSelectMention={() => {}}
      />,
    );
    expect(paletteHtml).toContain('Codex 技能与指令');
    expect(paletteHtml).toContain('frontend-ui-copy');
    expect(paletteHtml).toContain('adobe-cleanup-audio');
    expect(paletteHtml).not.toContain('69312da8e4dc81919370cb86fd172b6c');
    expect(paletteHtml).toContain('题材风格');
    expect(paletteHtml).toContain('专项能力');
    expect(paletteHtml).toContain('我的技能');
    expect(paletteHtml).toContain('旅行 Vlog');

    const { view } = fixture('base');
    const mentions = buildMentionOptions(view, '');
    expect(mentions.length).toBeGreaterThan(0);

    const stripHtml = renderToStaticMarkup(
      <ComposerAttachmentStrip
        attachments={[
          {
            id: 'img-1',
            kind: 'image',
            name: '参考风格.png',
            mimeType: 'image/png',
            data: 'AA==',
            previewUrl: 'data:image/png;base64,AA==',
          },
          {
            id: 'doc-1',
            kind: 'document',
            name: '产品介绍.md',
            text: '# 产品',
            bytes: 2048,
          },
        ]}
        authorizedFolders={[
          { id: 'folder-1', name: '三亚素材', mediaCount: 12, docCount: 1, source: 'work' },
        ]}
        convertingId={null}
        onRemoveAttachment={() => {}}
        onConvertImageToAsset={() => {}}
        onOpenFolderMenu={() => {}}
      />,
    );
    expect(stripHtml).toContain('参考风格.png');
    expect(stripHtml).toContain('转为素材');
    expect(stripHtml).toContain('产品介绍.md');
    expect(stripHtml).toContain('三亚素材 (13)');

    const plusHtml = renderToStaticMarkup(
      <ComposerPlusMenu
        authorizedFolders={[
          { id: 'folder-1', name: '三亚素材', mediaCount: 12, docCount: 1, source: 'work' },
        ]}
        onPickFiles={() => {}}
        onPickFolder={() => {}}
        onOpenSkills={() => {}}
        onOpenMentions={() => {}}
        onRemoveFolder={() => {}}
      />,
    );
    expect(plusHtml).toContain('添加素材或文稿');
    expect(plusHtml).toContain('关联素材文件夹');
    expect(plusHtml).toContain('已授权素材目录（1）');

    const tagsHtml = renderToStaticMarkup(
      <UserMessageTags
        skills={[{ id: 'vlog', label: '旅行 Vlog' }]}
        attachments={[{ kind: 'document', name: '脚本.md', bytes: 512 }]}
      />,
    );
    expect(tagsHtml).toContain('旅行 Vlog');
    expect(tagsHtml).toContain('脚本.md');

    const galleryHtml = renderToStaticMarkup(
      <SkillGalleryPopover
        skills={skills}
        selectedSkillIds={['vlog']}
        acpAgentName="Codex"
        onSelectSkill={() => {}}
        onClose={() => {}}
      />,
    );
    expect(galleryHtml).toContain('创作技能库');
    expect(galleryHtml).toContain('导演技能');
    expect(galleryHtml).toContain('Codex');
    expect(galleryHtml).toContain('frontend-ui-copy');
  });
});

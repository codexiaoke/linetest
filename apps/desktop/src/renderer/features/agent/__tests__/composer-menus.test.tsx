import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  buildMentionOptions,
  ComposerAttachmentStrip,
  ComposerCommandPalette,
  ComposerPlusMenu,
  detectCommandTrigger,
  filterSkills,
  UserMessageTags,
} from '../ComposerMenus';
import { fixture } from '../../../shared/testing';

describe('ComposerMenus', () => {
  it('准确识别输入框中的 / 技能与 @ 引用触发位置', () => {
    expect(detectCommandTrigger('/', 1)).toEqual({ mode: 'skill', query: '', start: 0, end: 1 });
    expect(detectCommandTrigger('/vlog', 5)).toEqual({
      mode: 'skill',
      query: 'vlog',
      start: 0,
      end: 5,
    });
    expect(detectCommandTrigger('请帮我剪 @第一幕', 9)).toEqual({
      mode: 'mention',
      query: '第一幕',
      start: 5,
      end: 9,
    });
    expect(detectCommandTrigger('https://example.com/a', 21)).toBeNull();
  });

  it('支持技能模糊筛选、分组渲染及附件与气泡标签渲染', () => {
    const skills = [
      { id: 'vlog', label: '旅行 Vlog', description: '实拍踩点剪辑', category: 'genre' as const },
      {
        id: 'portrait',
        label: '9:16 竖屏重排',
        description: '横屏转竖屏构图',
        category: 'capability' as const,
      },
      { id: 'my-style', label: '我的片头', description: '自定义模板', category: 'custom' as const },
    ];
    expect(filterSkills(skills, 'vlog').map((s) => s.id)).toEqual(['vlog']);
    expect(filterSkills(skills, '竖屏').map((s) => s.id)).toEqual(['portrait']);

    const paletteHtml = renderToStaticMarkup(
      <ComposerCommandPalette
        mode="skill"
        query=""
        skills={skills}
        selectedSkillIds={['vlog']}
        mentions={[]}
        activeIndex={0}
        onHoverIndex={() => {}}
        onSelectSkill={() => {}}
        onSelectMention={() => {}}
      />,
    );
    expect(paletteHtml).toContain('题材风格');
    expect(paletteHtml).toContain('专项能力');
    expect(paletteHtml).toContain('我的技能');
    expect(paletteHtml).toContain('旅行 Vlog');

    const { view } = fixture('base');
    const mentions = buildMentionOptions(view, '');
    expect(mentions.length).toBeGreaterThan(0);

    const stripHtml = renderToStaticMarkup(
      <ComposerAttachmentStrip
        skills={skills.slice(0, 1)}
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
        onRemoveSkill={() => {}}
        onRemoveAttachment={() => {}}
        onConvertImageToAsset={() => {}}
        onOpenFolderMenu={() => {}}
      />,
    );
    expect(stripHtml).toContain('/旅行 Vlog');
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
    expect(tagsHtml).toContain('/旅行 Vlog');
    expect(tagsHtml).toContain('脚本.md');
  });
});

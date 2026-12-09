import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ClipSchema, DesktopRequestSchema } from '@linetest/contracts';
import type { ClipView, Send } from '../../../shared/model';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import { ClipConfigDialog } from '../ClipConfigDialog';

function baseView() {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error('缺少作品');
  return view;
}

describe('ClipConfigDialog 非代码片段配置弹窗', () => {
  it('旁白片段展示主字幕与双语副文表单，原始 JSON 默认折叠', () => {
    const view = baseView();
    const clip: ClipView = ClipSchema.parse({
      id: 'voice-1',
      title: '芯片在等什么',
      range: { startTick: 0, endTick: 180000 },
      activeTakeId: 't1',
      takes: [
        {
          id: 't1',
          label: '首版配音',
          payload: {
            kind: 'narration',
            text: '模型吐字慢，**芯片**却在等数据。',
            secondaryText: 'The chip is waiting for data.',
            words: [],
          },
        },
      ],
    });

    const html = renderToStaticMarkup(
      <ClipConfigDialog
        clip={clip}
        view={view}
        editable
        send={vi.fn<Send>()}
        report={vi.fn()}
        close={vi.fn()}
      />,
    );
    expect(html).toContain('旁白与字幕配置 · 芯片在等什么');
    expect(html).toContain('aria-label="主字幕文本"');
    expect(html).toContain('aria-label="双语副文"');
    expect(html).toContain('保存字幕配置');
    expect(html).toContain('高级 · 查看原始定义 (JSON)');
    expect(html).toContain('hidden=""');
  });

  it('音频与视频媒体片段分别展示对应配置项并正确下发播放命令', () => {
    const view = baseView();
    const audioClip: ClipView = ClipSchema.parse({
      id: 'bgm-1',
      title: '宇宙氛围',
      range: { startTick: 0, endTick: 360000 },
      activeTakeId: 'ta',
      takes: [
        {
          id: 'ta',
          label: '底乐',
          payload: {
            kind: 'media',
            assetId: 'asset-bgm',
            stream: 'audio',
            playback: { mode: 'play', speed: 1, reverse: false, loop: true },
          },
        },
      ],
    });

    const buttons = vi.spyOn(ui, 'Button');
    const send = vi.fn<Send>().mockResolvedValue(true);
    try {
      const audioHtml = renderToStaticMarkup(
        <ClipConfigDialog
          clip={audioClip}
          view={view}
          editable
          send={send}
          report={vi.fn()}
          close={vi.fn()}
        />,
      );
      expect(audioHtml).toContain('音频配置 · 宇宙氛围');
      expect(audioHtml).toContain('aria-label="播放倍速"');
      expect(audioHtml).toContain('aria-label="循环播放"');
      expect(audioHtml).not.toContain('aria-label="填充方式"');

      const saveBtn = buttons.mock.calls.find(([props]) => props.children === '保存播放设置')?.[0];
      if (!saveBtn?.onClick) throw Error('缺少保存播放设置按钮');
      Reflect.apply(saveBtn.onClick, undefined, []);
      expect(send).toHaveBeenCalledTimes(1);
      const req = send.mock.calls[0]?.[0];
      expect(DesktopRequestSchema.parse(req)).toEqual({
        type: 'command',
        command: {
          type: 'set_media_playback',
          clipId: 'bgm-1',
          takeId: 'ta',
          playback: { mode: 'play', speed: 1, reverse: false, loop: true },
        },
      });
    } finally {
      buttons.mockRestore();
    }

    const visualClip: ClipView = ClipSchema.parse({
      id: 'video-1',
      title: '录屏演示',
      range: { startTick: 0, endTick: 240000 },
      activeTakeId: 'tv',
      takes: [
        {
          id: 'tv',
          label: '录屏',
          payload: { kind: 'media', assetId: 'asset-cap', stream: 'visual' },
        },
      ],
    });
    const visualHtml = renderToStaticMarkup(
      <ClipConfigDialog
        clip={visualClip}
        view={view}
        editable
        send={vi.fn<Send>()}
        report={vi.fn()}
        close={vi.fn()}
      />,
    );
    expect(visualHtml).toContain('媒体配置 · 录屏演示');
    expect(visualHtml).toContain('aria-label="播放模式"');
    expect(visualHtml).toContain('aria-label="填充方式"');
    expect(visualHtml).toContain('aria-label="不透明度"');
  });

  it('内置组件片段展示可视化组件表单及多版本切换器', () => {
    const view = baseView();
    const clip = view.work.tracks.find((t) => t.kind === 'main')?.clips[0];
    if (!clip) throw Error('缺少主画片段');

    const html = renderToStaticMarkup(
      <ClipConfigDialog
        clip={clip}
        view={view}
        editable
        send={vi.fn<Send>()}
        report={vi.fn()}
        close={vi.fn()}
      />,
    );
    expect(html).toContain('组件配置 · 说明卡');
    expect(html).toContain('保存组件配置');
    expect(html).toContain('aria-label="切换片段版本"');
    expect(html).toContain('v1 · 候选 A');
  });
});

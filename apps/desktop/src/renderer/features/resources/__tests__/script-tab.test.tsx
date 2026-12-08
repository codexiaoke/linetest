import { expect, it, vi } from 'vitest';
import * as React from 'react';
import { DesktopRequestSchema } from '@linetest/contracts';
import * as ui from '../../../shared/ui';
import type { ResourcePanelProps } from '../ResourcePanel';
import { NarrationEditor } from '../NarrationEditor';
import { useNarrationTasks } from '../useNarrationTasks';
import { ScriptTab as ScriptPanel } from '../ScriptTab';
import { addClip } from '../clip-factory';
import { renderActions, resourceProps } from './resource-fixture';

vi.mock('react/jsx-dev-runtime', { spy: true });

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof React>();
  return { ...react, useState: vi.fn(react.useState) };
});

function ScriptTab(props: ResourcePanelProps) {
  const tasks = useNarrationTasks(props.send, props.view.status === 'base');
  return <ScriptPanel {...props} tasks={tasks} />;
}

function scriptProps() {
  const props = resourceProps();
  const makeLine = (id: string, start: number, text: string) => {
    const clip = addClip('narration', 'voice', start, id).clip;
    const payload = clip.takes[0]?.payload;
    if (payload?.kind !== 'narration') throw Error('缺少旁白');
    payload.text = text;
    payload.words = [{ id: 'mid', text: '中点', startTick: 90000, endTick: 132000 }];
    return clip;
  };
  const first = makeLine('first', 60000, '先取中点，再决定方向。');
  const second = makeLine('second', 300000, '下一句台词。');
  const main = addClip('code_stepper', 'main', 60000, 'code').clip;
  const overlay = {
    ...addClip('callout_card', 'overlay', 0, 'card').clip,
    anchor: { targetClipId: 'first', cueId: 'mid', offsetTicks: 2000 },
  };
  const tracks = [
    { id: 'voice-2', kind: 'voice', title: '人声二', clips: [second] },
    { id: 'voice-1', kind: 'voice', title: '人声一', clips: [first] },
    { id: 'main', kind: 'main', title: '主画面', clips: [main] },
    { id: 'over', kind: 'overlay', title: '叠加', clips: [overlay] },
  ] as const;
  const clips = tracks.flatMap((track) =>
    track.clips.map((clip) => {
      const range = clip.id === 'card' ? { startTick: 152000, endTick: 392000 } : clip.range;
      return {
        clipId: clip.id,
        trackId: track.id,
        range,
        startFrame: range.startTick / 2000,
        endFrame: range.endTick / 2000,
      };
    }),
  );
  return {
    ...props,
    tick: 150000,
    view: {
      ...props.view,
      work: { ...props.view.work, tracks, fps: { numerator: 30, denominator: 1 } },
      timeline: { clips, unresolved: [] },
    },
  };
}
it('跨人声轨串起字幕，保留原文，高亮当前句和局部词时间段', () => {
  const props = scriptProps();
  const { html, click } = renderActions(<ScriptTab {...props} />);
  const lines = html.match(/<article\b[\s\S]*?<\/article>/g);
  expect(lines).toHaveLength(2);
  expect(lines?.[0]).toContain('aria-current="time"');
  expect(lines?.[0]).toContain('先取<mark>中点</mark>，再决定方向。');
  expect(lines?.[0]).toContain('纯字幕');
  expect(lines?.[1]).toContain('下一句台词。');
  expect(lines?.[1]).not.toContain('aria-current');
  expect(lines?.[1]).not.toContain('说明卡');
  click('字幕');
  expect(props.select).toHaveBeenLastCalledWith('first', 30);
  click('代码步进');
  expect(props.select).toHaveBeenLastCalledWith('code', 30);
  click('中点 · 说明卡');
  expect(props.select).toHaveBeenLastCalledWith('card', 76);
  expect(renderActions(<ScriptTab {...props} tick={192000} />).html).not.toContain('<mark>');
  const atBoundary = renderActions(<ScriptTab {...props} tick={300000} />).html.match(
    /<article\b[\s\S]*?<\/article>/g,
  );
  expect(atBoundary?.[0]).not.toContain('aria-current');
  expect(atBoundary?.[1]).toContain('aria-current="time"');
  expect(atBoundary?.[1]).not.toContain('代码步进');
});
it('空作品可在播放头添加首条纯文字字幕', () => {
  const props = resourceProps();
  const { html, click } = renderActions(<ScriptTab {...props} />);
  expect(html).toContain('暂无字幕');
  click('添加首条字幕');
  expect(props.send.mock.calls[0]?.[0]).toMatchObject({
    command: { type: 'add_clip', trackId: 'voice', clip: { range: { startTick: 90000 } } },
  });
});

it('逐句及全部配音通过同一入口，全部配音按时间顺序等待上一句', async () => {
  const props = scriptProps();
  props.send.mockResolvedValue(true);
  const draw = () => renderActions(<ScriptTab {...props} />);
  draw().click('生成配音');
  expect(props.send).toHaveBeenLastCalledWith({ type: 'generate_tts', clipId: 'first' });
  props.send.mockClear();
  const { click } = draw();
  click('全部配音');
  click('生成配音');
  expect(props.send).toHaveBeenCalledTimes(1);
  await Promise.resolve();
  expect(props.send.mock.calls.map(([r]) => r)).toEqual([
    { type: 'generate_tts', clipId: 'first' },
    { type: 'generate_tts', clipId: 'second' },
  ]);
  await draw().submit('字幕导出');
  expect(props.send).toHaveBeenLastCalledWith({
    type: 'export_subtitles',
    format: 'srt',
    bilingual: false,
  });
});
it('已配音字幕可重配或转为纯字幕，无字幕时批量工具禁用', () => {
  const props = scriptProps();
  const clip = props.view.work.tracks[0].clips[0];
  const payload = clip.takes[0]?.payload;
  if (payload?.kind !== 'narration') throw Error('缺少测试字幕');
  payload.assetId = 'voice-file';
  const { html, click } = renderActions(<ScriptTab {...props} />);
  expect(html).toContain('已配音');
  expect(html).toContain('改词');
  click('重配');
  expect(props.send).toHaveBeenCalledWith({ type: 'generate_tts', clipId: 'second' });
  click('识别对齐');
  expect(props.send).toHaveBeenLastCalledWith({
    type: 'align_voice_asr',
    clipId: 'second',
    detectSilences: true,
  });
  click('仅留字幕');
  expect(props.send).toHaveBeenLastCalledWith({
    type: 'command',
    command: {
      type: 'edit_take',
      clipId: clip.id,
      takeId: clip.activeTakeId,
      text: payload.text,
      clearAudio: true,
    },
  });
  const empty = renderActions(<ScriptTab {...resourceProps()} />);
  expect(() => empty.click('全部配音')).toThrow();
  expect(() => empty.click('静音自动排时')).toThrow();
});

it('字幕样式修改只覆盖成片字幕样式，并派发静音排时和双语导出请求', async () => {
  const props = scriptProps();
  const select = vi.spyOn(ui, 'Select');
  try {
    const { html, click, submit } = renderActions(<ScriptTab {...props} />);
    const style = select.mock.calls.find(([field]) => field['aria-label'] === '成片字幕风格');
    expect(style?.[0].options).toContainEqual({ value: 'cinema', label: '影院高亮' });
    style?.[0].onChange?.('cinema');
    expect(props.send).toHaveBeenLastCalledWith({
      type: 'command',
      command: {
        type: 'set_visual_theme',
        visualTheme: { ...props.view.work.visualTheme, subtitleStyle: 'cinema' },
      },
    });
    click('静音自动排时');
    expect(props.send).toHaveBeenLastCalledWith({ type: 'apply_silent_pacing' });
    expect(html).toContain('role="checkbox"');
    expect(html).toContain('双语导出');
    const fields = new FormData();
    fields.set('bilingual', 'yes');
    await submit('字幕导出', fields);
    expect(props.send).toHaveBeenLastCalledWith({
      type: 'export_subtitles',
      format: 'srt',
      bilingual: true,
    });
  } finally {
    select.mockRestore();
  }
});

it('只修改双语副文时原子切换候选并保留主文、音频与词锚', async () => {
  const { send, view } = scriptProps();
  const clip = view.work.tracks[0].clips[0];
  const payload = clip.takes[0]?.payload;
  if (payload?.kind !== 'narration') throw Error('缺少测试字幕');
  payload.assetId = 'voice-file';
  payload.secondaryText = 'Original translation';
  const close = vi.fn();
  send.mockResolvedValue(true);
  const state = vi.mocked(React.useState);
  try {
    state.mockImplementationOnce(() => [payload.text, vi.fn()]);
    state.mockImplementationOnce(() => [' New translation ', vi.fn()]);
    const { html, submit } = renderActions(
      <NarrationEditor clip={clip} payload={payload} send={send} close={close} disabled={false} />,
    );
    expect(html).toContain('双语副文');
    expect(html).toContain('**关键词**');
    await submit('编辑字幕');
  } finally {
    state.mockClear();
  }
  const request = DesktopRequestSchema.parse(send.mock.lastCall?.[0]);
  if (request.type !== 'commands') throw Error('缺少原子编辑请求');
  const [add, adopt] = request.commands;
  if (add?.type !== 'add_take') throw Error('缺少新候选');
  expect(add.take.payload).toEqual({ ...payload, secondaryText: 'New translation' });
  expect(adopt).toEqual({ type: 'switch_take', clipId: clip.id, takeId: add.take.id });
  expect(close).toHaveBeenCalledOnce();
});

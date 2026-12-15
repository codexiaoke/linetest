import { expect, it, vi } from 'vitest';
import { createMediaClip, type AssetRecord } from '@linetest/contracts';
import { buildElementClip, DirectorComposerContext } from '../../../shared/model';
import { ScriptTab } from '../tabs/ScriptTab';
import { renderActions, resourceProps } from './resource-fixture';

function scriptProps() {
  const props = resourceProps();
  const makeLine = (id: string, start: number, text: string) => {
    const clip = buildElementClip('narration', start, id);
    const payload = clip.takes[0]?.payload;
    if (payload?.kind !== 'narration') throw Error('缺少旁白');
    payload.text = text;
    payload.words = [{ id: 'mid', text: '中点', startTick: 90000, endTick: 132000 }];
    return clip;
  };
  const first = makeLine('first', 60000, '先取中点，再决定方向。');
  const second = makeLine('second', 300000, '下一句台词。');
  const main = buildElementClip('code_stepper', 60000, 'code');
  const overlay = {
    ...buildElementClip('callout_card', 0, 'card'),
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
  expect(lines?.[0]).toContain('未配音');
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
it('空作品只显示空态，不提供手动编辑', () => {
  const { html } = renderActions(<ScriptTab {...resourceProps()} />);
  expect(html).toContain('暂无字幕');
  expect(html).not.toContain('<button');
});

it('双语字幕展示配音状态，点击跳转和引用分别定位原片段', () => {
  const props = scriptProps();
  const clip = props.view.work.tracks[0].clips[0];
  const payload = clip.takes[0]?.payload;
  if (payload?.kind !== 'narration') throw Error('缺少测试字幕');
  payload.assetId = 'voice-file';
  payload.secondaryText = 'Next sentence.';
  const api = { suggest: vi.fn(), addReference: vi.fn(), setSelectionReferences: vi.fn() };
  const { html, click } = renderActions(
    <DirectorComposerContext value={api}>
      <ScriptTab {...props} />
    </DirectorComposerContext>,
  );
  expect(html).toContain('已配音');
  expect(html).toContain('Next sentence.');
  expect(html).not.toMatch(
    /改词|重配|识别对齐|仅留字幕|录制口播|新建字幕|全部配音|读音词典|静音自动排时|导出字幕/,
  );
  expect(html).toContain('title="00:05.000"');
  click('00:05下一句台词。Next sentence.');
  expect(props.select).toHaveBeenCalledExactlyOnceWith('second', 150);
  click('引用字幕 下一句台词。');
  expect(api.addReference).toHaveBeenCalledExactlyOnceWith({
    kind: 'clip',
    clipId: 'second',
    label: payload.text,
  });
  expect(props.select).toHaveBeenCalledTimes(1);
  expect(props.send).not.toHaveBeenCalled();
});

it('挂靠丢失时只解释原因，不显示内部标识', () => {
  const props = scriptProps();
  const unresolved = [{ clipId: 'lost-clip', targetClipId: 'lost-target', cueId: 'lost-cue' }];
  const view = { ...props.view, timeline: { ...props.view.timeline, unresolved } };
  const { html } = renderActions(<ScriptTab {...props} view={view} />);
  expect(html).toContain('可以让导演重新对齐');
  expect(html).not.toMatch(/lost-clip|lost-target|lost-cue/);
});

it('字幕区保留导入音频跳转，移除识别对齐', () => {
  const props = resourceProps();
  const asset: AssetRecord = {
    id: 'audio',
    kind: 'audio',
    sha256: 'a'.repeat(64),
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/imported.wav' },
  };
  const clip = createMediaClip({
    asset,
    title: '导入的口播',
    startTick: 60000,
    id: 'imported',
    takeId: 'take',
  });
  const view = {
    ...props.view,
    work: {
      ...props.view.work,
      assets: [asset],
      tracks: [{ id: 'audio', kind: 'audio' as const, title: '音频', clips: [clip] }],
    },
    timeline: {
      clips: [
        { clipId: clip.id, trackId: 'audio', range: clip.range, startFrame: 30, endFrame: 150 },
      ],
      unresolved: [],
    },
  };
  const { html, click } = renderActions(<ScriptTab {...props} view={view} />);
  expect(html).toContain('导入的口播');
  expect(html).not.toContain('识别对齐');
  expect(html).toContain('title="00:01.000"');
  click('00:01导入的口播');
  expect(props.select).toHaveBeenCalledExactlyOnceWith('imported', 30);
  expect(props.send).not.toHaveBeenCalled();
});

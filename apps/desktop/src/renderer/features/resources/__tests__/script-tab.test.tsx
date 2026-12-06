import { expect, it } from 'vitest';
import { ScriptTab } from '../ScriptTab';
import { addClip } from '../clip-factory';
import { renderActions, resourceProps } from './resource-fixture';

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
it('跨人声轨串起台词，保留原文，高亮当前句和局部词时间段', () => {
  const props = scriptProps();
  const { html, click } = renderActions(<ScriptTab {...props} />);
  const lines = html.match(/<article\b[\s\S]*?<\/article>/g);
  expect(lines).toHaveLength(2);
  expect(lines?.[0]).toContain('aria-current="time"');
  expect(lines?.[0]).toContain('先取<mark>中点</mark>，再决定方向。');
  expect(lines?.[1]).toContain('下一句台词。');
  expect(lines?.[1]).not.toContain('aria-current');
  expect(lines?.[1]).not.toContain('说明卡');
  click('旁白');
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
it('空作品可在播放头添加首句旁白', () => {
  const props = resourceProps();
  const { html, click } = renderActions(<ScriptTab {...props} />);
  expect(html).toContain('暂无旁白台词');
  click('添加首句旁白');
  expect(props.send.mock.calls[0]?.[0]).toMatchObject({
    command: { type: 'add_clip', trackId: 'voice', clip: { range: { startTick: 90000 } } },
  });
});

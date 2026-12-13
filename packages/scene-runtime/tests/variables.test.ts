import { expect, it } from 'vitest';
import { evalFrame, prepareWorkScenes, renderFrameToHtml } from '../src/index.js';
import { clip, timelineFor, track, wide, workFor } from './fixtures.js';

it('准备阶段固化原语文字，变量改值使缓存失效，旧快照与带花括号的原文不变', async () => {
  const work = workFor();
  const name = { id: 'name', label: '型号', value: 'L2' };
  work.variables = [name];
  work.tracks = [
    track(
      'main',
      clip('参数', {
        kind: 'primitive_scene',
        objects: [{ kind: 'callout_card', id: 'c', title: { $var: 'name' }, body: '型号 {name}' }],
        actions: [],
      }),
    ),
  ];
  const timeline = timelineFor(work);
  const before = await prepareWorkScenes(work, timeline);
  const render = (prepared: typeof before) => renderFrameToHtml(evalFrame(prepared, 30, wide));
  const html = render(before);
  expect(html).toContain('L2');
  expect(html).toContain('型号 {name}');
  expect(await prepareWorkScenes(work, timeline, { cache: before })).toBe(before);
  name.value = 'S3';
  const after = await prepareWorkScenes(work, timeline, { cache: before });
  expect(render(after)).toContain('S3');
  expect(render(before)).toEqual(html);
  expect(JSON.stringify(after)).not.toContain('$var');
  expect(JSON.stringify(work)).toContain('$var');
});

it('部件坐标改值同时刷新横竖版布局，派生布局不写回模板参数', async () => {
  const work = workFor();
  const x = { id: 'x', label: '焦点', value: 0.2 };
  work.variables = [x];
  work.tracks = [
    track(
      'overlay',
      clip('标注', {
        kind: 'custom_scene',
        templateId: 'overlay_part_callout',
        path: 'scenes/label.ts',
        props: { x: { $var: 'x' }, y: 0.3, title: '接口' },
      }),
    ),
  ];
  const layout = async () => {
    const payload = (await prepareWorkScenes(work, timelineFor(work))).clips[0]?.payload;
    if (payload?.kind !== 'custom_scene') throw new Error('缺少模板');
    expect(payload.props.x).toBe(x.value);
    return payload.props.preparedLayouts;
  };
  const before = await layout();
  x.value = 0.8;
  expect(await layout()).not.toEqual(before);
  expect(JSON.stringify(work)).not.toContain('preparedLayouts');
});

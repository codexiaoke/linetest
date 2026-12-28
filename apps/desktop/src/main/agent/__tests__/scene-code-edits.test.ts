import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { directorWorkPort } from '../../workbench/director-work-port.js';
import { ToolDispatcher } from '../runtime/index.js';
import {
  add,
  clip,
  importScreenshot,
  openWork,
  type DirectorWorkFixture,
} from './director-tools-harness.js';

const sources = {
  html: 'export function renderFrame() { return { html: "<b>初稿</b>" } }',
  svg: 'export function renderFrame() { return "<svg><text>初稿</text></svg>" }',
  canvas2d: 'export function renderFrame(ctx) { ctx.ctx2d.fillText("初稿", 10, 50) }',
  three:
    'export function setup(env) { env.scene.name = "初稿" }\nexport function renderFrame(ctx) { ctx.render() }',
};
const edits = [{ find: '初稿', replace: '修订' }];

async function accept(f: DirectorWorkFixture, input: object) {
  const result = await f.call('write_scene', input);
  if (result.card.status === 'pending') await f.review(result.card.cardId, 'accept');
  return result;
}

async function inspect(f: DirectorWorkFixture, clipId: string) {
  const result = await f.call('inspect_work', { clipId, includeSource: true });
  const details = result.clips?.[0];
  assert(details?.source);
  return { clip: details.clip, source: details.source.source };
}

function savedState(f: DirectorWorkFixture) {
  return {
    manifest: f.manifest(),
    scenes: readdirSync(join(f.directory, 'scenes'), { recursive: true }).sort(),
    cards: f.host
      .getSnapshot()
      .session.messages.flatMap((message) =>
        message.items.flatMap((item) =>
          item.kind === 'modification' ? [{ id: item.card.cardId, status: item.card.status }] : [],
        ),
      ),
  };
}

it.each(['html', 'svg', 'canvas2d', 'three'] as const)(
  'ACP 工具桥局部修改 %s，保留采用候选的属性和片段定位',
  async (runtime) => {
    const f = await openWork();
    const code = sources[runtime];
    const props = { settings: { size: 20 }, lines: ['一', '二'] };
    const title = '开场';
    const { clipId } = await accept(f, {
      code,
      runtime,
      props,
      title,
      atSec: 1.25,
      durationSec: 3,
      track: 'overlay',
    });
    const original = await inspect(f, clipId);
    expect(original.source).toBe(code);
    const before = f.manifest();
    f.surface.mockClear();
    const result = await f.call('write_scene', { clipId, edits });
    expect(result).toMatchObject({ clipId, trackId: 'overlay', startSec: 1.25, endSec: 4.25 });
    expect(result.card.commands.map((c) => c.type)).toEqual(['add_take', 'switch_take']);
    expect(f.manifest()).toBe(before);
    if (runtime === 'canvas2d' || runtime === 'three')
      expect(f.surface.mock.lastCall?.[0]).toMatchObject({ runtime, props });
    await f.review(result.card.cardId, 'accept');
    const next = await inspect(f, clipId);
    expect(next.source).toBe(code.replace('初稿', '修订'));
    expect(next.clip).toMatchObject({
      title,
      range: original.clip.range,
      takes: [{ label: title, payload: { kind: 'custom_scene', runtime, props } }],
    });
    expect(next.clip.activeTakeId).not.toBe(original.clip.activeTakeId);
  },
);

it.each(['\r\n', '\n'])('按序替换并删除，保留字面符号与源码换行 %j', async (newline) => {
  const f = await openWork();
  const other = newline === '\n' ? '\r\n' : '\n';
  const code = ['// 头', '// .*[a]', '// 尾', sources.html, ''].join(newline);
  const { clipId } = await accept(f, { code });
  await accept(f, {
    clipId,
    edits: [
      { find: '// .*[a]' + other + '// 尾', replace: '// 中' + other + '// 新' },
      { find: '// 中' + other, replace: '' },
      { find: '// 新', replace: '// $& $1 $$' },
    ],
  });
  expect((await inspect(f, clipId)).source).toBe(
    ['// 头', '// $& $1 $$', sources.html, ''].join(newline),
  );
});

it('任一处匹配失败、整批相抵或试跑失败都不留新文件和修改卡', async () => {
  const f = await openWork();
  const { clipId } = await accept(f, { code: '// aaaa\n' + sources.html });
  const before = savedState(f);
  const submit = (find: string, replace: string) =>
    f.call('write_scene', { clipId, edits: [...edits, { find, replace }] });
  await expect(submit('初稿', '找不到')).rejects.toThrow(
    '第 2 处没有找到要替换的内容，请先用 inspect_work 读取当前源码。',
  );
  await expect(submit('aa', '重复')).rejects.toThrow(
    '第 2 处匹配到 3 处，请把 find 写长一些，确保只出现一次。',
  );
  await expect(submit('修订', '初稿')).rejects.toThrow('替换后没有变化，无需提交。');
  await expect(submit('renderFrame', 'broken')).rejects.toThrow('必须导出');
  await expect(submit('return', 'throw Error("失败"); return')).rejects.toThrow('失败');
  expect(savedState(f)).toEqual(before);
});

it('多候选切回旧版后，正在试看的待审卡和方案前卡都不改变 inspect_work 的替换基准', async () => {
  const f = await openWork();
  const { clipId } = await accept(f, {
    code: sources.svg,
    runtime: 'svg',
    takeId: 'first',
    props: { v: 1 },
  });
  await accept(f, { code: sources.html, clipId, props: { v: 2 } });
  await f.command({ type: 'switch_take', clipId, takeId: 'first' });
  const plan = '调色';
  const pending = await f.call('write_scene', {
    clipId,
    plan,
    code: sources.html.replace('初稿', '待审'),
  });
  await f.review(pending.card.cardId, 'preview');
  const original = await inspect(f, clipId);
  expect(original.source).toBe(sources.svg);
  const following = await f.call('write_scene', { clipId, plan, edits });
  const expected = original.source.replace('初稿', '修订');
  expect(readFileSync(join(f.directory, following.stagingPath), 'utf8')).toBe(expected);
  await f.review(following.card.cardId, 'reject');
  const replacement = await f.call('write_scene', {
    clipId,
    edits,
    supersedesCardId: pending.card.cardId,
  });
  expect(replacement.card.supersedesCardId).toBe(pending.card.cardId);
  await f.review(replacement.card.cardId, 'accept');
  expect(await inspect(f, clipId)).toMatchObject({
    source: expected,
    clip: { takes: [{ payload: { runtime: 'svg', props: { v: 1 } } }] },
  });
});

it('连续接受两次局部修改后，按卡撤销逐次恢复对应源码和候选', async () => {
  const f = await openWork();
  const { clipId } = await accept(f, { code: sources.html });
  const original = await inspect(f, clipId);
  const first = await accept(f, { clipId, edits, props: { count: 2 } });
  const revised = await inspect(f, clipId);
  const second = await accept(f, {
    clipId,
    edits: [{ find: '<b>修订</b>', replace: '<i>修订</i>' }],
  });
  expect(await inspect(f, clipId)).toMatchObject({
    source: sources.html.replace('<b>初稿</b>', '<i>修订</i>'),
    clip: { takes: [{ payload: { props: { count: 2 } } }] },
  });
  await f.host.dispatch({ type: 'review_card', cardId: second.card.cardId, action: 'undo' });
  expect(await inspect(f, clipId)).toEqual(revised);
  await f.host.dispatch({ type: 'review_card', cardId: first.card.cardId, action: 'undo' });
  expect(await inspect(f, clipId)).toEqual(original);
});

it('局部修改仍由 HTML 规划器检查排版、移除点击声并添加转场和音效', async () => {
  const f = await openWork();
  await accept(f, { code: sources.html });
  const code = `
    export function pointerPath() { return [{ at: 0.2, target: "save", click: true }] }
    export function renderFrame() { return { html: '<button data-lt-id="save">初稿</button>' } }
  `;
  const { clipId } = await accept(f, { code });
  const oldClick = f.work().tracks.find((t) => t.kind === 'audio')?.clips[0];
  assert(oldClick);
  const measure = vi.spyOn(f.inspector, 'measureHtml');
  const result = await accept(f, {
    clipId,
    edits,
    runtime: 'html',
    clickSound: false,
    durationSec: 2,
    transitionIn: { kind: 'slide', sfx: 'pop' },
  });
  expect(measure).toHaveBeenCalled();
  expect(result).toMatchObject({ startSec: 4, endSec: 6 });
  expect(result.card.commands).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: 'remove_clip', clipId: oldClick.id }),
      expect.objectContaining({ type: 'add_transition' }),
      expect.objectContaining({ type: 'add_clip', trackId: 'audio' }),
    ]),
  );
});

it('拒绝模板、图片、显式更换运行时及锁定片段或元素', async () => {
  const f = await openWork();
  const template = await accept(f, { templateId: 'canvas_blueprint_orbit' });
  const asset = await importScreenshot(f);
  await f.command(add('overlay', clip('photo', { kind: 'media', assetId: asset.id }, 0, 60_000)));
  const { clipId } = await accept(f, { code: sources.svg, runtime: 'svg' });
  const before = savedState(f);
  for (const id of [template.clipId, 'photo'])
    await expect(f.call('write_scene', { clipId: id, edits })).rejects.toThrow(
      '这个片段不是代码画面，不能局部修改。',
    );
  await expect(f.call('write_scene', { clipId, edits, runtime: 'html' })).rejects.toThrow(
    '局部修改不能更换 runtime，请改用 code 重写。',
  );
  expect(savedState(f)).toEqual(before);
  for (const elementId of ['label', undefined]) {
    await f.command({ type: 'lock_clip', clipId, elementId });
    const locked = savedState(f);
    await expect(f.call('write_scene', { clipId, edits })).rejects.toThrow('已定稿锁定');
    expect(savedState(f)).toEqual(locked);
    await f.command({ type: 'unlock_clip', clipId, elementId });
  }
});

it('内置导演沿用旧版 SVG 默认值，通过真实派发器按一次制作计入画面', async () => {
  const f = await openWork('auto_accept_edits');
  const path = 'scenes/legacy.ts';
  writeFileSync(join(f.directory, path), sources.svg);
  const clipId = 'legacy';
  await f.command(add('main', clip(clipId, { kind: 'custom_scene', path }, 0, 60_000)));
  const conversationId = await f.newConversation();
  const current = f.host['current'];
  assert(current);
  const dispatcher = new ToolDispatcher(directorWorkPort(f.host['ctx'], current), conversationId);
  const result = await dispatcher.dispatch(
    { callId: 'revise', name: 'write_scene', args: { clipId, edits } },
    new AbortController().signal,
  );
  expect(result).toMatchObject({ isError: false, quality: { scenes: [clipId] } });
  expect(await inspect(f, clipId)).toMatchObject({
    source: sources.svg.replace('初稿', '修订'),
    clip: { takes: [{ payload: { runtime: 'svg' } }] },
  });
});

it('异步烟测期间作品变化时丢弃本轮局部修改', async () => {
  const f = await openWork();
  const { clipId } = await accept(f, { code: sources.canvas2d, runtime: 'canvas2d' });
  const before = savedState(f);
  vi.spyOn(f.inspector, 'smokeRenderSurface').mockImplementationOnce(async () => {
    await f.command({ type: 'lock_clip', clipId });
  });
  await expect(f.call('write_scene', { clipId, edits })).rejects.toThrow('画面校验期间作品已修改');
  const after = savedState(f);
  expect(after.scenes).toEqual(before.scenes);
  expect(after.cards).toEqual(before.cards);
});

it('ActRig 制卡回传动作问题，非法轨道不留下候选，按片段返修保留动作参数', async () => {
  const f = await openWork();
  const code = `export function setup(env) { return env.motion.actrig.resolve(env.props.actrig); }
    export function renderFrame(ctx, action) {
      ctx.drawActors([ctx.motion.actrig.sample(action, ctx.timeSec)], {heightCm:220});
    }`;
  const scene = { code, runtime: 'canvas2d', durationSec: 2 };
  const before = savedState(f);
  await expect(f.call('write_scene', { ...scene, props: { actrig: '不存在' } })).rejects.toThrow(
    '未知动作',
  );
  expect(savedState(f)).toEqual(before);
  const props = {
    actrig: { name: '远伸', duration: 2, tracks: { rightWrist: [[0, [-250, 20, 40]]] } },
  };
  const result = await accept(f, { ...scene, props });
  expect(result.diagnostics).toContainEqual({
    code: 'OUT_OF_REACH',
    message: expect.stringMatching(/0\.000 秒.*rightWrist/),
  });
  const updated = await f.call('write_scene', {
    clipId: result.clipId,
    edits: [{ find: '220', replace: '240' }],
  });
  expect(updated.diagnostics).toEqual(result.diagnostics);
  expect(f.surface.mock.lastCall?.[0]).toMatchObject({ props });
});

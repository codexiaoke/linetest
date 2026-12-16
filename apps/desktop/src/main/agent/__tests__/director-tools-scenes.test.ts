import assert from 'node:assert/strict';
import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { PreviewBranches, SceneBranches, SceneSource, SingleNarration } from '@linetest/contracts';
import { buildCompactMcpToolResult } from '../../../acp-bridge/compact-tools.js';
import { add, clip, narration, openWork, png, primitive } from './director-tools-harness.js';

it('暂存模板通过编译和冒烟渲染，且可独立抽取投影帧和报告布局问题', async () => {
  const f = await openWork();
  await f.command(
    add(
      'overlay',
      clip('note', primitive, 0, 60_000, {
        transform: {
          x: -0.9,
          y: 0,
          width: 1,
          height: 1,
          rotationDegrees: 0,
          opacity: 1,
          blendMode: 'normal',
          fit: 'contain',
        },
      }),
    ),
  );
  const before = f.manifest();
  const other = await f.call('propose_timeline_edit', {
    summary: '其他正在试看的卡',
    commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
  });
  await f.review(other.card.cardId, 'preview');
  const template = SceneBranches.template.output.parse(
    await f.call('propose_scene', {
      kind: 'template',
      templateId: 'canvas_blueprint_orbit',
      summary: '加入舞台',
      startTick: 0,
    }),
  );
  expect(template.card.status).toBe('pending');
  expect(f.surface).toHaveBeenCalledTimes(2);
  const source = SceneSource.output.parse(
    await f.call('inspect_clip', { path: template.stagingPath }),
  );
  expect(source.source).toContain('renderFrame');
  const input = { aspectRatio: '16:9', frameIndices: [0] };
  const projection = PreviewBranches.frames.output.parse(
    await f.call('preview', { mode: 'frames', ...input, cardId: template.card.cardId }),
  );
  expect(f.surface).toHaveBeenCalledTimes(3);
  expect(f.surface.mock.lastCall?.[0]).toMatchObject({ path: template.stagingPath });
  expect(f.capture.mock.lastCall?.[0]).toContain('data-surface-runtime="canvas2d"');
  expect(projection.frames[0]?.image).toEqual({
    mimeType: 'image/png',
    data: png.toString('base64'),
  });
  expect(projection.frames[0]?.issues).toContainEqual(
    expect.objectContaining({ kind: 'outside_safe_area', elementIds: ['note'] }),
  );
  expect(f.host.getSnapshot().view).toMatchObject({ status: 'preview', cardId: other.card.cardId });
  await f.call('preview', { mode: 'frames', ...input });
  expect(f.capture.mock.lastCall?.[0]).not.toContain('data-surface-runtime');
  expect(f.manifest()).toBe(before);
  await expect(f.call('preview', { mode: 'frames', ...input, cardId: 'missing' })).rejects.toThrow(
    '修改卡不存在',
  );
  await f.review(template.card.cardId, 'accept');
  const promoted = template.stagingPath.replace('scenes/.staging/', 'scenes/');
  expect(existsSync(join(f.directory, template.stagingPath))).toBe(false);
  expect(readFileSync(join(f.directory, promoted), 'utf8')).toBe(source.source);
  expect(f.manifest()).toContain(promoted);
  await expect(
    f.call('preview', { mode: 'frames', ...input, cardId: template.card.cardId }),
  ).rejects.toThrow('待审修改卡');
});

it('入场淡入不触发持续透明提醒，始终透明仍提示', async () => {
  const f = await openWork();
  const propose = (opacity: string) =>
    f.call('propose_custom_scene', {
      summary: '透明度抽检',
      runtime: 'html',
      fileName: 'fade.ts',
      takeId: 'fade',
      label: '淡入',
      durationTicks: 60_000,
      code: `export function renderFrame({ progress }) {
        return {html:'<div>标题</div>',css:'div{opacity:'+(${opacity})+'}'}
      }`,
    });
  const fade = await propose('progress');
  expect(fade.diagnostics ?? []).toEqual([]);
  await f.review(fade.card.cardId, 'reject');
  expect((await propose('0')).diagnostics?.map((d) => d.code)).toEqual(['hidden_opacity']);
});

it('界面复刻通过导演桥回传跨帧去重诊断，试看和抽帧只渲染净化后的内容', async () => {
  const f = await openWork();
  const code = `
    export function pointerPath(){return [{at:0.2,target:"save",click:true}]}
    export function renderFrame({ui,progress}) {
      return {
        html:'<script>unsafeBody()</script><button onclick="unsafeClick()" data-lt-id="save">保存</button>',
        css: ui.pressed('save') ? 'button{transform:rotateX(10deg)}' :
          progress === 1 ? 'button{will-change:transform}' : 'button{opacity:0}'
      };
    }`;
  const result = await f.call('propose_custom_scene', {
    summary: '界面交互',
    runtime: 'html',
    fileName: 'ui.ts',
    takeId: 'demo',
    label: '保存',
    durationTicks: 60_000,
    code,
  });
  const { card, stagingPath, diagnostics } = result;
  expect(diagnostics?.map((d) => d.code).sort()).toEqual([
    'transform_3d',
    'unsafe_attribute',
    'unsafe_tag',
    'will_change',
  ]);
  expect(diagnostics?.every((d) => d.message.length > 0)).toBe(true);
  const receipt = buildCompactMcpToolResult(result);
  expect(receipt.structuredContent).toMatchObject({ diagnostics });
  expect(readFileSync(join(f.directory, stagingPath), 'utf8')).toBe(code);
  await f.review(card.cardId, 'preview');
  const view = f.host.getSnapshot().view;
  assert(view.status === 'preview');
  expect(view.work.assets).toHaveLength(1);
  await f.call('preview', {
    mode: 'frames',
    aspectRatio: '16:9',
    frameIndices: [6],
    cardId: card.cardId,
  });
  const html = f.capture.mock.lastCall?.[0];
  expect(html).toContain('<foreignObject');
  expect(html).toContain('data-lt-pointer');
  expect(html).toContain('保存');
  expect(html).toContain('will-change:auto!important');
  expect(f.surface).not.toHaveBeenCalled();
  const unsafe = /<script>|unsafeBody|onclick|unsafeClick/i;
  expect(JSON.stringify([result, receipt, view, html, f.manifest()])).not.toMatch(unsafe);
  await f.review(card.cardId, 'accept');
  await f.call('preview', { mode: 'frames', aspectRatio: '16:9', frameIndices: [6] });
  expect(f.capture.mock.lastCall?.[0]).toBe(html);
  expect(JSON.stringify(f.manifest())).not.toMatch(unsafe);

  const clipId = f.work().tracks.find((t) => t.kind === 'main')?.clips[0]?.id;
  assert(clipId);
  const clean = 'export function renderFrame({width}: {width:number}){return "<b>按钮</b>"}';
  const next = await f.call('propose_custom_scene', {
    clipId,
    summary: '修正界面',
    runtime: 'html',
    fileName: 'fixed.ts',
    takeId: 'fixed',
    label: '按钮',
    code: clean,
  });
  expect(next).not.toHaveProperty('diagnostics');
  await f.review(next.card.cardId, 'accept');
  expect(await f.call('inspect_clip', { clipId, includeSource: true })).toMatchObject({
    source: { path: 'scenes/fixed.ts', source: clean },
  });
  await f.call('preview', { mode: 'frames', aspectRatio: '16:9', frameIndices: [0] });
  expect(f.capture.mock.lastCall?.[0]).toContain('<b>按钮</b>');
});

it('抽取待审帧使用已校验源码，磁盘上缺失的正式画面明确报错', async () => {
  const f = await openWork();
  const scene = await f.call('propose_custom_scene', {
    summary: '固定源码',
    fileName: 'frozen.ts',
    label: '画面',
    takeId: 'frozen',
    code: 'export function evalFrame() { return "<svg><text>ORIGINAL</text></svg>"; }',
  });
  const path = join(f.directory, scene.stagingPath);
  const original = readFileSync(path);
  const inspect = f.inspector.inspect.bind(f.inspector);
  const inspectSpy = vi.spyOn(f.inspector, 'inspect').mockImplementationOnce(async (...args) => {
    writeFileSync(
      path,
      'export function evalFrame() { return "<svg><text>SWAPPED</text></svg>"; }',
    );
    return inspect(...args);
  });
  // 真实导演常省略画幅：抽帧应按被抽作品画幅，而不是报参数校验失败。
  await f.call('preview', { mode: 'frames', frameIndices: [0], cardId: scene.card.cardId });
  expect(inspectSpy).toHaveBeenCalledOnce();
  expect(inspectSpy.mock.lastCall?.[1]).toMatchObject({ aspectRatio: '16:9' });
  expect(f.capture.mock.lastCall?.[0]).toContain('ORIGINAL');
  expect(f.capture.mock.lastCall?.[0]).not.toContain('SWAPPED');
  await expect(f.review(scene.card.cardId, 'accept')).rejects.toThrow('制卡后已变化');
  writeFileSync(path, original);
  await f.review(scene.card.cardId, 'accept');
  rmSync(join(f.directory, 'scenes/frozen.ts'));
  await expect(
    f.call('preview', { mode: 'frames', aspectRatio: '16:9', frameIndices: [0] }),
  ).rejects.toThrow('自定义画面无法抽帧');
});

it('暂存名跨会话保留，拒绝与删除只清理所属卡，清单 inode 保持不变', async () => {
  const f = await openWork();
  await f.command(narration('voice', '保留原导语。', 0, 60_000));
  const manifest = join(f.directory, 'linetest.json');
  const before = f.manifest();
  const inode = statSync(manifest).ino;
  const audio = join(f.directory, '.linetest/pending-audio');
  const scene = {
    summary: '重复名称',
    fileName: 'same.ts',
    takeId: 'example',
    label: '候选画面',
    code: 'export function evalFrame() { return "<svg/>"; }',
  };
  const first = await f.call('propose_custom_scene', scene);
  const firstConv = f.host.getSnapshot().session.activeConversationId;
  if (!firstConv) throw Error('缺少首个会话');
  await f.call('propose_narration', { mode: 'synthesize', clipIds: ['voice'] });
  const firstWav = readdirSync(audio)[0];
  if (!firstWav) throw Error('缺少待审配音');
  const firstPath = join(f.directory, first.stagingPath);
  const firstSource = join(f.root, 'temporarily-missing.ts');
  renameSync(firstPath, firstSource);

  await f.newConversation();
  const second = await f.call('propose_custom_scene', scene);
  expect(second.stagingPath).not.toBe(first.stagingPath);
  renameSync(firstSource, firstPath);
  await expect(
    f.call('propose_timeline_edit', {
      summary: '引用其他待审卡的暂存名',
      commands: first.card.commands,
      stagingScenePaths: [first.stagingPath],
    }),
  ).rejects.toThrow('暂存文件已关联待审卡');
  const secondNarration = SingleNarration.output.parse(
    await f.call('propose_narration', { mode: 'synthesize', clipIds: ['voice'] }),
  );
  const secondWav = readdirSync(audio).find((name) => name !== firstWav);
  if (!secondWav) throw Error('第二张配音卡须有独立暂存文件');
  await f.host.dispatch({ type: 'delete_conversation', conversationId: firstConv });
  expect(existsSync(firstPath)).toBe(false);
  expect(readdirSync(audio)).toEqual([secondWav]);
  const snapshots = join(f.directory, '.linetest/staged-snapshots');
  expect(readdirSync(snapshots)).toHaveLength(1);
  await f.review(second.card.cardId, 'reject');
  await f.review(secondNarration.card.cardId, 'reject');
  expect(readdirSync(audio)).toEqual([]);
  expect(readdirSync(snapshots)).toEqual([]);
  expect(readdirSync(join(f.directory, 'scenes/.staging'))).toEqual([]);
  expect(f.manifest()).toBe(before);
  expect(statSync(manifest).ino).toBe(inode);
});

it('模板按解析时间判断重叠，也拦截制卡后抢占的主画区间', async () => {
  const f = await openWork();
  await f.command([
    add(
      'voice',
      clip('voice', { kind: 'narration', text: '时间基准', words: [] }, 40_000, 80_000, {
        cues: [{ id: 'point', label: '切点', atTick: 2_000 }],
      }),
    ),
    add(
      'main',
      clip('anchored', primitive, 0, 20_000, {
        anchor: { targetClipId: 'voice', cueId: 'point', offsetTicks: 0 },
      }),
    ),
  ]);
  const input = { summary: '插入舞台', templateId: 'canvas_blueprint_orbit', startTick: 50_000 };
  await expect(f.call('propose_scene', { kind: 'template', ...input })).rejects.toThrow(
    '目标区间已占用',
  );
  expect(f.surface).not.toHaveBeenCalled();
  const { card, stagingPath } = SceneBranches.template.output.parse(
    await f.call('propose_scene', { kind: 'template', ...input, startTick: 62_000 }),
  );
  await f.command(add('main', clip('manual', primitive, 63_000, 64_000)));
  const before = f.manifest();
  await expect(f.review(card.cardId, 'accept')).rejects.toThrow('目标区间已占用');
  expect(f.manifest()).toBe(before);
  expect(existsSync(join(f.directory, stagingPath))).toBe(true);
});

it('真实导演工具链路：原位模板替换 → preview(frames) 投影抽帧 → 接受落盘并保留原 take', async () => {
  const f = await openWork();
  await f.command([
    add('main', clip('scene-formula', primitive, 0, 180_000)),
    add('overlay', clip('overlay-note', primitive, 30_000, 120_000)),
  ]);
  const before = f.manifest();

  // 1. 原位替换已有主画片段，无需先插片尾再 inspect_clip(path)
  const replaced = SceneBranches.template.output.parse(
    await f.call('propose_scene', {
      kind: 'template',
      summary: '原位替换为公式推演原理模板',
      clipId: 'scene-formula',
      templateId: 'principle_formula_stage',
      props: {
        title: '投机解码接受概率',
        lhs: 'P_{acc}(x) =',
        terms: [{ text: 'min(1, p(x) ÷ q(x))', note: '概率上限 100%', tone: 'accent' }],
        beats: [0.2, 1.0, 2.0],
      },
    }),
  );
  expect(replaced.card.status).toBe('pending');
  expect(replaced.card.commands.map((c) => c.type)).toEqual(['add_take', 'switch_take']);
  expect(existsSync(join(f.directory, replaced.stagingPath))).toBe(true);
  expect(f.manifest()).toBe(before);

  // 2. 用 preview(frames)(cardId) 抽取待审替换卡的投影帧，验证走暂存 canvas2d 表面且不污染正式作品
  const projection = PreviewBranches.frames.output.parse(
    await f.call('preview', {
      mode: 'frames',
      aspectRatio: '16:9',
      frameIndices: [15],
      cardId: replaced.card.cardId,
    }),
  );
  expect(f.surface.mock.lastCall?.[0]).toMatchObject({
    clipId: 'scene-formula',
    path: replaced.stagingPath,
  });
  expect(f.capture.mock.lastCall?.[0]).toContain('data-surface-runtime="canvas2d"');
  expect(projection.frames[0]?.image).toEqual({
    mimeType: 'image/png',
    data: png.toString('base64'),
  });
  expect(f.manifest()).toBe(before);

  // 3. 接受修改卡，验证转正到 scenes/、时间范围不变、保留原 take 且可撤销
  await f.review(replaced.card.cardId, 'accept');
  const promoted = replaced.stagingPath.replace('scenes/.staging/', 'scenes/');
  expect(existsSync(join(f.directory, replaced.stagingPath))).toBe(false);
  expect(existsSync(join(f.directory, promoted))).toBe(true);
  const targetClip = f.work().tracks[0]?.clips.find((c) => c.id === 'scene-formula');
  expect(targetClip?.range).toEqual({ startTick: 0, endTick: 180_000 });
  expect(targetClip?.takes).toHaveLength(2);
  expect(targetClip?.takes[0]?.id).toBe('old');
  const activeTake = targetClip?.takes.find((t) => t.id === targetClip.activeTakeId);
  expect(activeTake?.payload).toMatchObject({
    kind: 'custom_scene',
    path: promoted,
    runtime: 'canvas2d',
  });

  // 接受后正式作品直接抽帧也命中已转正的模板源码
  await f.call('preview', { mode: 'frames', aspectRatio: '16:9', frameIndices: [15] });
  expect(f.surface.mock.lastCall?.[0]).toMatchObject({
    clipId: 'scene-formula',
    path: promoted,
  });
});

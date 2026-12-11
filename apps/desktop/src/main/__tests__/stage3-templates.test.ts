import { mkdtempSync, readFileSync, readdirSync, rmSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  ClipSchema,
  SCENE_TEMPLATE_CATALOG,
  VideoToolSchemas,
  WorkDocumentSchema,
} from '@linetest/contracts';
import { transpileCustomSceneSource } from '../custom-scene-compiler.js';
import { JobQueue } from '../job-queue.js';
import { coreDomain, unavailableFrames } from '../ports.js';
import { buildSceneTemplate } from '../scene-templates.js';
import { SessionLog } from '../session-log.js';
import { videoTool } from '../video-tools.js';
import { WorkEditor } from '../work-editor.js';
import { WorkRepository } from '../work-repository.js';
import { currentWork, withMediaWork } from './media-fixtures.js';

it.each(SCENE_TEMPLATE_CATALOG)('$id 源码可编译，写入后可预检、撤销与重做', async (meta) => {
  const { code, defaultProps } = buildSceneTemplate(meta.id);
  const compiled = transpileCustomSceneSource(code, meta.id + '.ts', meta.runtime);
  await withMediaWork(async (host, directory) => {
    const explicit = meta.runtime === 'canvas2d' && meta.category !== 'overlay';
    const track = currentWork(host).tracks.find(
      (t) => t.kind === (explicit || meta.category === 'overlay' ? 'overlay' : 'main'),
    );
    if (!track) throw new Error('缺少测试轨道');
    const request = {
      type: 'insert_scene_template',
      templateId: meta.id,
      startTick: 2000,
      ...(explicit && { trackId: track.id }),
    };
    await host.dispatch(request);
    const clips = () => currentWork(host).tracks.find((t) => t.id === track.id)?.clips;
    const clip = clips()?.[0];
    const payload = clip?.takes.find((take) => take.id === clip.activeTakeId)?.payload;
    if (payload?.kind !== 'custom_scene') throw new Error('缺少舞台候选');
    expect(clip?.range).toEqual({ startTick: 2000, endTick: 2000 + meta.durationTicks });
    expect(payload).toMatchObject({ runtime: meta.runtime, props: defaultProps });
    expect(payload.path).toMatch(new RegExp('^scenes/' + meta.id + '-[0-9a-f-]+\\.ts$'));
    expect(readFileSync(join(directory, payload.path), 'utf8')).toBe(code);
    expect(await host.readCustomScene(payload.path)).toBe(compiled);
    expect(await host.preflightExport(['16:9', '9:16'])).toMatchObject({ ok: true });
    await host.dispatch({ type: 'undo' });
    expect(clips()).toEqual([]);
    await expect(host.readCustomScene(payload.path)).rejects.toThrow('未在当前作品中引用');
    await host.dispatch({ type: 'redo' });
    expect(await host.readCustomScene(payload.path)).toBe(compiled);
    await host.dispatch(request);
    expect(clips()?.[1]?.range.startTick).toBe(clip?.range.endTick);
    expect(clips()?.[1]?.takes[0]?.payload).not.toEqual(payload);
  });
});

it('目标轨道无效或清单并发变更时不残留模板和撤销记录', async () => {
  await withMediaWork(async (host, directory) => {
    const request = { type: 'insert_scene_template', templateId: 'three_hero_stage', startTick: 0 };
    const entries = () => readdirSync(join(directory, 'scenes'));
    const initial = entries();
    await expect(host.dispatch({ ...request, trackId: 'missing' })).rejects.toThrow(
      '找不到目标轨道',
    );
    appendFileSync(join(directory, 'linetest.json'), '\n');
    await expect(host.dispatch(request)).rejects.toThrow();
    expect(entries()).toEqual(initial);
    expect(host.getSnapshot().undoCount).toBe(0);
  });
});

it('五类新原语均经修改卡接受落盘，导演工具列出十二类', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'lt-primitive-'));
  const work = coreDomain.create('原语示例', '16:9');
  const track = work.tracks.find((t) => t.kind === 'main');
  if (!track) throw new Error('缺少主画轨');
  track.clips.push(
    ClipSchema.parse({
      id: 'clip',
      title: '示例',
      range: { startTick: 0, endTick: 60_000 },
      activeTakeId: 'base',
      takes: [
        {
          id: 'base',
          label: '原稿',
          payload: { kind: 'primitive_scene', objects: [], actions: [] },
        },
      ],
    }),
  );
  const repo = WorkRepository.create(directory, work);
  const queue = new JobQueue();
  const editor = new WorkEditor(repo, new SessionLog(repo.index, () => {}), coreDomain, () => {});
  const call = (name: 'get_editing_guide' | 'propose_primitive_scene', input: unknown) =>
    videoTool(editor, queue, unavailableFrames, name, input, new AbortController().signal);
  const diskClip = () =>
    WorkDocumentSchema.parse(
      JSON.parse(readFileSync(join(directory, 'linetest.json'), 'utf8')),
    ).tracks.find((t) => t.id === track.id)?.clips[0];
  try {
    const { markdown } = VideoToolSchemas.get_editing_guide.output.parse(
      await call('get_editing_guide', { topic: 'primitives' }),
    );
    const objects = [
      {
        kind: 'data_chart',
        chartType: 'bar',
        title: '耗时',
        items: [{ id: 'm', label: '读取', value: 8 }],
      },
      { kind: 'quote_card', source: '采访', quote: '追踪延迟', highlights: ['延迟'] },
      { kind: 'compare_table', columns: ['旧', '新'], rows: [{ id: 'r', cells: [12, 8] }] },
      {
        kind: 'metric_hud',
        title: '耗时',
        layout: 'counter',
        metrics: [{ id: 'm', label: '读取', fromValue: 12, value: 8 }],
      },
      { kind: 'pip_frame', style: 'browser_window', title: '演示' },
    ];
    for (const object of objects) {
      const scene = {
        kind: 'primitive_scene',
        objects: [{ id: 'subject', ...object }],
        actions: [],
      };
      const { card } = VideoToolSchemas.propose_primitive_scene.output.parse(
        await call('propose_primitive_scene', {
          clipId: 'clip',
          takeId: object.kind,
          label: object.kind,
          summary: '试用原语',
          scene,
        }),
      );
      expect(card.status).toBe('pending');
      expect(diskClip()?.activeTakeId).not.toBe(object.kind);
      editor.review(card.cardId, 'accept');
      const clip = diskClip();
      expect(clip?.activeTakeId).toBe(object.kind);
      expect(clip?.takes.find((t) => t.id === object.kind)?.payload).toMatchObject(scene);
    }
    for (const kind of [
      'code_stepper',
      'terminal_box',
      'diagram_graph',
      'matrix_grid',
      'queue_track',
      'callout_card',
      'math_formula',
      ...objects.map((o) => o.kind),
    ])
      expect(markdown).toContain(kind);
  } finally {
    queue.close();
    repo.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

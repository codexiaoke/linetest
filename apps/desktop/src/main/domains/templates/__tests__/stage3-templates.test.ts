import { mkdtempSync, readFileSync, readdirSync, rmSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  VideoToolSchemas,
  ClipSchema,
  SCENE_TEMPLATE_CATALOG,
  WorkDocumentSchema,
} from '@linetest/contracts';
import { transpileCustomSceneSource } from '../../../infra/media/custom-scene-compiler.js';
import { JobQueue } from '../../../infra/job-queue.js';
import { coreDomain, unavailableFrames } from '../../../infra/ports.js';
import { buildSceneTemplate } from '../stage/scene-templates.js';
import { SessionLog } from '../../work/storage/session-log.js';
import { videoTool } from '../../../agent/video-tools/video-tools.js';
import { WorkEditor } from '../../work/editor/work-editor.js';
import { WorkRepository } from '../../work/storage/work-repository.js';
import {
  acceptEdit,
  callDirector,
  currentWork,
  withTemplateWork,
} from '../../../__tests__/fixtures/media-fixtures.js';

it.each(SCENE_TEMPLATE_CATALOG)('$id 源码可编译，写入后可预检、撤销与重做', async (meta) => {
  const { code, defaultProps } = buildSceneTemplate(meta.id);
  const compiled = transpileCustomSceneSource(code, meta.id + '.ts', meta.runtime);
  await withTemplateWork(async (host, directory) => {
    const explicit = meta.runtime === 'canvas2d' && meta.category !== 'overlay';
    const track = currentWork(host).tracks.find(
      (t) => t.kind === (explicit || meta.category === 'overlay' ? 'overlay' : 'main'),
    );
    if (!track) throw new Error('缺少测试轨道');
    const request = {
      summary: '加入模板',
      templateId: meta.id,
      props: defaultProps,
      atSec: 1 / 30,
      track: track.id,
    };
    await acceptEdit(host, 'write_scene', request);
    const clips = () => currentWork(host).tracks.find((t) => t.id === track.id)?.clips;
    const clip = clips()?.[0];
    const payload = clip?.takes.find((take) => take.id === clip.activeTakeId)?.payload;
    if (payload?.kind !== 'custom_scene') throw new Error('缺少舞台候选');
    expect(clip?.range).toEqual({ startTick: 2000, endTick: 2000 + meta.durationTicks });
    expect(payload).toMatchObject({ runtime: meta.runtime, props: defaultProps });
    expect(payload.path).toMatch(/^scenes\/scene-[a-f0-9]{8}\.ts$/);
    expect(readFileSync(join(directory, payload.path), 'utf8')).toBe(code);
    expect(await host.readCustomScene(payload.path)).toBe(compiled);
    expect(await host.preflightExport(['16:9', '9:16'])).toMatchObject({ ok: true });
    await host.dispatch({ type: 'undo' });
    expect(clips()).toEqual([]);
    await expect(host.readCustomScene(payload.path)).rejects.toThrow('未在当前作品中引用');
    await host.dispatch({ type: 'redo' });
    expect(await host.readCustomScene(payload.path)).toBe(compiled);
    if (track.kind === 'main')
      await expect(callDirector(host, 'write_scene', request)).rejects.toThrow();
    await acceptEdit(host, 'write_scene', {
      ...request,
      atSec: (2000 + meta.durationTicks) / 60000,
    });
    expect(clips()?.[1]?.range.startTick).toBe(clip?.range.endTick);
    expect(clips()?.[1]?.takes[0]?.payload).not.toEqual(payload);
  });
});

it('目标轨道无效或清单并发变更时不残留模板和撤销记录', async () => {
  await withTemplateWork(async (host, directory) => {
    const request = {
      summary: '加入模板',
      templateId: 'three_hero_stage',
      atSec: 0,
    };
    const entries = () => readdirSync(join(directory, 'scenes'));
    const initial = entries();
    await expect(
      callDirector(host, 'write_scene', { ...request, track: 'missing' }),
    ).rejects.toThrow('找不到目标轨道');
    appendFileSync(join(directory, 'linetest.json'), '\n');
    await expect(acceptEdit(host, 'write_scene', request)).rejects.toThrow();
    expect(entries()).toEqual(initial);
    expect(host.getSnapshot().undoCount).toBe(0);
  });
});

const primitiveObjects = [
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

it('五类原语均可经 edit_timeline 添加候选并在接受后落盘', async () => {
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
  const call = (input: unknown) =>
    videoTool({
      editor,
      queue,
      frames: unavailableFrames,
      name: 'edit_timeline',
      input,
      request: new AbortController().signal,
    });
  const diskClip = () =>
    WorkDocumentSchema.parse(
      JSON.parse(readFileSync(join(directory, 'linetest.json'), 'utf8')),
    ).tracks.find((t) => t.id === track.id)?.clips[0];
  try {
    for (const object of primitiveObjects) {
      const scene = {
        kind: 'primitive_scene',
        objects: [{ id: 'subject', ...object }],
        actions: [],
      };
      const result = VideoToolSchemas.edit_timeline.output.parse(
        await call({
          summary: '试用原语',
          commands: [
            {
              type: 'add_take',
              clipId: 'clip',
              take: { id: object.kind, label: object.kind, payload: scene },
            },
            { type: 'switch_take', clipId: 'clip', takeId: object.kind },
          ],
        }),
      );
      if (!('card' in result)) throw new Error('缺少原语修改卡');
      const { card } = result;
      expect(card.status).toBe('pending');
      expect(diskClip()?.activeTakeId).not.toBe(object.kind);
      editor.review(card.cardId, 'accept');
      const clip = diskClip();
      expect(clip?.activeTakeId).toBe(object.kind);
      expect(clip?.takes.find((t) => t.id === object.kind)?.payload).toMatchObject(scene);
    }
  } finally {
    queue.close();
    repo.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

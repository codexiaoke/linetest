import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  ClipSchema,
  formatSceneTemplateHeader,
  parseSceneTemplateHeader,
  SCENE_TEMPLATE_RUNTIME_VERSION,
  stripSceneTemplateHeader,
  WorkDocumentSchema,
  VideoToolSchemas,
  type SceneTemplateId,
} from '@linetest/contracts';
import { JobQueue } from '../../../infra/job-queue.js';
import { coreDomain } from '../../../infra/ports.js';
import { runExportPreflight } from '../../export/export-preflight.js';
import { buildSceneTemplate } from '../stage/scene-templates.js';
import { SessionLog } from '../../work/storage/session-log.js';
import {
  auditWorkSceneTemplates,
  formatOutdatedTemplatesNotice,
} from '../versioning/template-versioning.js';
import { videoTool } from '../../../agent/video-tools/video-tools.js';
import { WorkEditor } from '../../work/editor/work-editor.js';
import { WorkRepository } from '../../work/storage/work-repository.js';

const tempDirs: string[] = [];
const repos: WorkRepository[] = [];
const queues: JobQueue[] = [];

function createTestWork(title = '模板运行时刷新测试') {
  const dir = mkdtempSync(join(tmpdir(), 'lt-tpl-refresh-'));
  tempDirs.push(dir);
  const work = coreDomain.create(title, '16:9');
  const repo = WorkRepository.create(dir, work);
  repos.push(repo);
  const log = new SessionLog(repo.index, () => {});
  const editor = new WorkEditor(repo, log, coreDomain, () => {});
  const queue = new JobQueue();
  queues.push(queue);
  return { dir, repo, log, editor, queue };
}

afterEach(() => {
  while (queues.length) queues.pop()?.close();
  while (repos.length) repos.pop()?.close();
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const distPropsStaged = {
  stages: [
    {
      at: 0,
      props: {
        title: '第一阶段：草稿与目标分布',
        categories: ['晴', '阴'],
        series: [
          { label: '大模型 p', values: [0.3, 0.7] },
          { label: '草稿 q', values: [0.6, 0.4] },
        ],
        mode: 'bars',
      },
    },
    {
      at: 4,
      props: {
        title: '第二阶段：正残差补采归一化',
        categories: ['晴', '阴'],
        series: [
          { label: '大模型 p', values: [0.3, 0.7] },
          { label: '草稿 q', values: [0.6, 0.4] },
        ],
        mode: 'bars',
        residual: { label: '补采分布', show: true, footerNote: '严格无偏' },
      },
    },
  ],
};

function setup() {
  const { dir, repo, editor, log, queue } = createTestWork();
  const request = new AbortController().signal;
  const frames = {
    inspect: vi.fn().mockResolvedValue({
      frames: [
        { frameIndex: 0, image: { mimeType: 'image/png', data: 'iVBORw0KGgo=' }, issues: [] },
      ],
    }),
    smokeRenderSurface: vi.fn(async () => {}),
  };
  const write = async (input: object) =>
    VideoToolSchemas.write_scene.output.parse(
      await videoTool({ editor, queue, request, frames, name: 'write_scene', input }),
    );
  async function notice(cardId?: string) {
    const result = VideoToolSchemas.preview_canvas.output.parse(
      await videoTool({
        editor,
        queue,
        request,
        frames,
        name: 'preview_canvas',
        input: { atSec: [0], cardId },
      }),
    );
    if (!('frames' in result)) throw Error('缺少预览帧');
    return result.templateNotice;
  }
  const { add, legacy } = sceneFixtures(editor);
  const audit = () => auditWorkSceneTemplates(repo.work, dir);
  const preflight = () => runExportPreflight(repo.work, dir, { aspectRatios: ['16:9'] });
  return { dir, repo, editor, log, frames, write, notice, add, legacy, audit, preflight };
}

function sceneFixtures(editor: WorkEditor) {
  const { repo } = editor;
  const dir = repo.directory;
  function add(
    id: string,
    code: string,
    props: object,
    locks?: { locked: boolean; elementIds: string[] },
  ) {
    const path = 'scenes/' + id + '.ts';
    writeFileSync(join(dir, path), code);
    const startTick = (repo.work.tracks[0]?.clips.length ?? 0) * 480000;
    editor.command({
      type: 'add_clip',
      trackId: 'main',
      clip: ClipSchema.parse({
        id,
        title: id,
        range: { startTick, endTick: startTick + 480000 },
        locks,
        activeTakeId: 'old',
        takes: [
          {
            id: 'old',
            label: '原稿',
            payload: { kind: 'custom_scene', runtime: 'canvas2d', path, props },
          },
        ],
      }),
    });
  }
  function legacy(
    id: string,
    templateId: SceneTemplateId,
    version: number | null,
    locks?: { locked: boolean; elementIds: string[] },
  ) {
    const built = buildSceneTemplate(templateId);
    const props =
      templateId === 'principle_distribution_compare' ? distPropsStaged : built.defaultProps;
    const body = stripSceneTemplateHeader(built.code);
    add(
      id,
      version === null ? body : formatSceneTemplateHeader(templateId, version) + '\n' + body,
      props,
      locks,
    );
    return { clipId: id, templateId, props };
  }
  return { add, legacy };
}

it('逐片升级无标记多阶段模板与旧版本模板，接受前仅更新预览，接受后清除预检提醒', async () => {
  const { dir, editor, legacy, write, audit, preflight, notice, log } = setup();
  const dist = legacy('dist', 'principle_distribution_compare', null);
  const matrix = legacy('matrix', 'principle_matrix_grid', 1);
  const before = audit();
  expect(before.currentRuntimeVersion).toBe(SCENE_TEMPLATE_RUNTIME_VERSION);
  expect(before.outdated).toMatchObject([
    { clipId: 'dist', runtimeVersion: null, detectedBy: 'legacy_signature' },
    { clipId: 'matrix', runtimeVersion: 1, detectedBy: 'header' },
  ]);
  const hint = formatOutdatedTemplatesNotice(before.outdated);
  expect(hint).toContain('2 个模板可刷新');
  expect(hint).toContain('write_scene({ clipId, templateId, props })');
  const check = await preflight();
  expect(check.ok).toBe(true);
  expect(check.issues).toContainEqual(
    expect.objectContaining({ category: 'outdated_template', severity: 'warning', message: hint }),
  );
  const manifest = () => readFileSync(join(dir, 'linetest.json'), 'utf8');
  const original = manifest();
  const first = await write(dist);
  const { card, stagingPath, clipId, startSec, endSec } = await write({
    ...dist,
    supersedesCardId: first.card.cardId,
  });
  expect(log.card(first.card.cardId).card).toMatchObject({
    status: 'superseded',
    supersededByCardId: card.cardId,
  });
  expect(existsSync(join(dir, first.stagingPath))).toBe(false);
  expect(card.supersedesCardId).toBe(first.card.cardId);
  expect(card.status).toBe('pending');
  expect([clipId, startSec, endSec]).toEqual(['dist', 0, 8]);
  expect(card.commands.map((c) => c.type)).toEqual(['add_take', 'switch_take']);
  const header = { templateId: dist.templateId, runtimeVersion: SCENE_TEMPLATE_RUNTIME_VERSION };
  expect(parseSceneTemplateHeader(readFileSync(join(dir, stagingPath), 'utf8'))).toEqual(header);
  expect(await notice()).toBe(hint);
  expect(await notice(card.cardId)).toContain('1 个模板可刷新');
  expect(manifest()).toBe(original);
  editor.review(card.cardId, 'accept');
  expect(audit().outdated.map((c) => c.clipId)).toEqual(['matrix']);
  const clip = WorkDocumentSchema.parse(JSON.parse(manifest())).tracks[0]?.clips[0];
  expect(clip?.takes).toHaveLength(2);
  expect(clip?.takes[0]?.id).toBe('old');
  const active = clip?.takes.find((t) => t.id === clip.activeTakeId)?.payload;
  if (active?.kind !== 'custom_scene') throw Error('缺少新模板候选');
  expect(active.templateId).toBe(dist.templateId);
  expect(active.props).toEqual(dist.props);
  expect(parseSceneTemplateHeader(readFileSync(join(dir, active.path), 'utf8'))).toEqual(header);
  const second = await write(matrix);
  expect(await notice(second.card.cardId)).toBeUndefined();
  editor.review(second.card.cardId, 'accept');
  expect(audit().outdated).toEqual([]);
  expect(audit().current.map((c) => c.clipId)).toEqual(['dist', 'matrix']);
  const after = await preflight();
  expect(after.ok).toBe(true);
  expect(after.issues.some((i) => i.category === 'outdated_template')).toBe(false);
  editor.command({ type: 'switch_take', clipId: 'dist', takeId: 'old' });
  expect(audit().outdated.map((c) => c.clipId)).toEqual(['dist']);
});

it.each([
  { locked: true, elementIds: [] },
  { locked: false, elementIds: ['lane-0'] },
])('定稿锁 %o 拦截原位升级，旧版仍可审计', async (locks) => {
  const { legacy, write, audit, frames } = setup();
  const input = legacy('locked', 'principle_timeline_bars', 1, locks);
  await expect(write(input)).rejects.toThrow('已定稿锁定');
  expect(frames.smokeRenderSurface).not.toHaveBeenCalled();
  expect(audit().outdated).toMatchObject([{ clipId: 'locked', runtimeVersion: 1 }]);
});

it('审计区分手写、无法识别、最新和参数失效的模板，升级拒绝错误参数和缺失片段', async () => {
  const { dir, repo, write, add, frames } = setup();
  const token = buildSceneTemplate('principle_token_stream');
  const props = { title: '缺少必填字段', tokens: [{ text: '词', state: 'accepted' }] };
  add('invalid', stripSceneTemplateHeader(token.code), props);
  const custom = 'export function renderFrame(ctx) { ctx.clear(ctx.theme.background); }';
  add('mystery', '// === Linetest 原理模板共享底座 ===\n' + custom, {});
  add('handwritten', custom, {});
  add('current', token.code, token.defaultProps);
  const result = auditWorkSceneTemplates(repo.work, dir, {
    clipIds: ['invalid', 'mystery', 'handwritten', 'current'],
  });
  expect(result.notTemplate).toMatchObject([{ clipId: 'handwritten' }]);
  expect(result.unidentified).toMatchObject([{ clipId: 'mystery', path: 'scenes/mystery.ts' }]);
  expect(result.current).toMatchObject([{ clipId: 'current' }]);
  expect(result.outdated).toMatchObject([
    { clipId: 'invalid', templateId: 'principle_token_stream' },
  ]);
  await expect(
    write({ clipId: 'invalid', templateId: 'principle_token_stream', props }),
  ).rejects.toThrow('producer');
  await expect(
    write({ clipId: 'missing', templateId: 'principle_token_stream', props: token.defaultProps }),
  ).rejects.toThrow('找不到目标片段：missing');
  expect(frames.smokeRenderSurface).not.toHaveBeenCalled();
});

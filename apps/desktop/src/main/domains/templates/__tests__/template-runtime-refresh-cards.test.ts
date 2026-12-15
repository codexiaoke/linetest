import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ClipSchema,
  formatSceneTemplateHeader,
  parseSceneTemplateHeader,
  PreviewBranches,
  SCENE_TEMPLATE_RUNTIME_VERSION,
  SceneBranches,
  stripSceneTemplateHeader,
  WorkDocumentSchema,
  type SceneTemplateId,
} from '@linetest/contracts';
import { JobQueue } from '../../../infra/job-queue.js';
import { coreDomain, unavailableFrames } from '../../../infra/ports.js';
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

function makeSceneClip(spec: {
  readonly id: string;
  readonly title: string;
  readonly startTick: number;
  readonly endTick: number;
  readonly takeId: string;
  readonly takeLabel: string;
  readonly path: string;
  readonly props: Record<string, unknown>;
  readonly templateId?: SceneTemplateId;
  readonly locks?: { readonly locked: boolean; readonly elementIds: string[] };
}) {
  return ClipSchema.parse({
    id: spec.id,
    title: spec.title,
    range: { startTick: spec.startTick, endTick: spec.endTick },
    activeTakeId: spec.takeId,
    ...(spec.locks ? { locks: spec.locks } : {}),
    takes: [
      {
        id: spec.takeId,
        label: spec.takeLabel,
        payload: {
          kind: 'custom_scene',
          path: spec.path,
          runtime: 'canvas2d',
          ...(spec.templateId ? { templateId: spec.templateId } : {}),
          props: spec.props,
        },
      },
    ],
  });
}

afterEach(() => {
  while (queues.length) queues.pop()?.close();
  while (repos.length) repos.pop()?.close();
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('原理与舞台模板一键刷新修改卡与范围过滤', () => {
  it('propose_scene(refresh_templates) 合并刷新多个落后片段（含 stages）为一张修改卡，跳过锁定/不兼容/无法识别片段，且遵守修改卡铁律', async () => {
    const { dir, repo, editor, queue } = createTestWork();
    const mainTrack = repo.work.tracks.find((t) => t.kind === 'main');
    if (!mainTrack) throw new Error('缺少主画面轨');
    mkdirSync(join(dir, 'scenes'), { recursive: true });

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
    const legacyDistPath = 'scenes/ep4-act3-legacy.ts';
    writeFileSync(
      join(dir, legacyDistPath),
      stripSceneTemplateHeader(
        buildSceneTemplate('principle_distribution_compare', distPropsStaged).code,
      ),
      'utf8',
    );

    const matrixBuilt = buildSceneTemplate('principle_matrix_grid');
    const v1MatrixPath = 'scenes/principle_matrix_grid-v1.ts';
    writeFileSync(
      join(dir, v1MatrixPath),
      `${formatSceneTemplateHeader('principle_matrix_grid', 1)}\n${stripSceneTemplateHeader(matrixBuilt.code)}`,
      'utf8',
    );

    const formulaBuilt = buildSceneTemplate('principle_formula_stage');
    const lockedFormulaPath = 'scenes/principle_formula_stage-locked.ts';
    writeFileSync(
      join(dir, lockedFormulaPath),
      stripSceneTemplateHeader(formulaBuilt.code),
      'utf8',
    );

    const tokenBuilt = buildSceneTemplate('principle_token_stream');
    const invalidTokenPath = 'scenes/principle_token_stream-bad.ts';
    writeFileSync(join(dir, invalidTokenPath), stripSceneTemplateHeader(tokenBuilt.code), 'utf8');

    const mysteryPath = 'scenes/principle_mystery-old.ts';
    writeFileSync(
      join(dir, mysteryPath),
      '// === Linetest 原理模板共享底座 ===\nexport function renderFrame(ctx) { ctx.clear(ctx.theme.background); }\n',
      'utf8',
    );

    const sweepBuilt = buildSceneTemplate('principle_param_sweep');
    const freshSweepPath = 'scenes/principle_param_sweep-current.ts';
    writeFileSync(join(dir, freshSweepPath), sweepBuilt.code, 'utf8');

    const handWrittenPath = 'scenes/custom-handwritten.ts';
    writeFileSync(
      join(dir, handWrittenPath),
      'export function renderFrame(ctx) { ctx.clear(ctx.theme.background); }\n',
      'utf8',
    );

    editor.command(
      [
        makeSceneClip({
          id: 'clip-staged-legacy',
          title: '第3幕 分布对比',
          startTick: 0,
          endTick: 480_000,
          takeId: 'orig-dist',
          takeLabel: '旧分布图',
          path: legacyDistPath,
          props: distPropsStaged,
        }),
        makeSceneClip({
          id: 'clip-matrix-v1',
          title: '第6幕 因果掩码',
          startTick: 480_000,
          endTick: 840_000,
          takeId: 'orig-matrix',
          takeLabel: '旧矩阵图',
          path: v1MatrixPath,
          templateId: 'principle_matrix_grid',
          props: matrixBuilt.defaultProps,
        }),
        makeSceneClip({
          id: 'clip-locked',
          title: '已锁公式幕',
          startTick: 840_000,
          endTick: 1_080_000,
          takeId: 'orig-formula',
          takeLabel: '旧公式',
          path: lockedFormulaPath,
          locks: { locked: true, elementIds: [] },
          props: formulaBuilt.defaultProps,
        }),
        makeSceneClip({
          id: 'clip-invalid-props',
          title: '旧参数失效幕',
          startTick: 1_080_000,
          endTick: 1_320_000,
          takeId: 'orig-token',
          takeLabel: '旧 Token 流',
          path: invalidTokenPath,
          props: { title: '缺少必填字段', tokens: [{ text: '词', state: 'accepted' }] },
        }),
        makeSceneClip({
          id: 'clip-unidentified',
          title: '未知模板幕',
          startTick: 1_320_000,
          endTick: 1_560_000,
          takeId: 'orig-mystery',
          takeLabel: '魔改旧模板',
          path: mysteryPath,
          props: {},
        }),
        makeSceneClip({
          id: 'clip-current',
          title: '最新参数扫描幕',
          startTick: 1_560_000,
          endTick: 1_800_000,
          takeId: 'orig-sweep',
          takeLabel: '最新扫描图',
          path: freshSweepPath,
          templateId: 'principle_param_sweep',
          props: sweepBuilt.defaultProps,
        }),
        makeSceneClip({
          id: 'clip-handwritten',
          title: '手写动效幕',
          startTick: 1_800_000,
          endTick: 2_040_000,
          takeId: 'orig-hand',
          takeLabel: '手写',
          path: handWrittenPath,
          props: {},
        }),
      ].map((clip) => ({ type: 'add_clip' as const, trackId: mainTrack.id, clip })),
    );

    const manifestBefore = readFileSync(join(dir, 'linetest.json'), 'utf8');
    const preflightBefore = await runExportPreflight(repo.work, dir, { aspectRatios: ['16:9'] });
    expect(preflightBefore.ok).toBe(true);
    const outdatedWarning = preflightBefore.issues.find((i) => i.category === 'outdated_template');
    expect(outdatedWarning?.severity).toBe('warning');
    expect(outdatedWarning?.message).toContain('4 个模板可刷新');

    const refreshRes = SceneBranches.refresh_templates.output.parse(
      await videoTool({
        editor,
        queue,
        frames: unavailableFrames,
        name: 'propose_scene',
        input: { kind: 'refresh_templates' },
        request: new AbortController().signal,
      }),
    );

    expect(readFileSync(join(dir, 'linetest.json'), 'utf8')).toBe(manifestBefore);
    expect(refreshRes.card?.status).toBe('pending');
    expect(refreshRes.currentRuntimeVersion).toBe(SCENE_TEMPLATE_RUNTIME_VERSION);
    expect(refreshRes.refreshedClips.map((c) => c.clipId)).toEqual([
      'clip-staged-legacy',
      'clip-matrix-v1',
    ]);
    expect(refreshRes.refreshedClips[0]).toMatchObject({
      templateId: 'principle_distribution_compare',
      fromVersion: null,
      toVersion: SCENE_TEMPLATE_RUNTIME_VERSION,
    });
    expect(refreshRes.refreshedClips[1]).toMatchObject({
      templateId: 'principle_matrix_grid',
      fromVersion: 1,
      toVersion: SCENE_TEMPLATE_RUNTIME_VERSION,
    });
    expect(refreshRes.card?.commands.map((cmd) => cmd.type)).toEqual([
      'add_take',
      'switch_take',
      'add_take',
      'switch_take',
    ]);
    expect(refreshRes.stagingScenePaths).toHaveLength(2);
    for (const staged of refreshRes.stagingScenePaths) {
      const code = readFileSync(join(dir, staged), 'utf8');
      expect(parseSceneTemplateHeader(code)?.runtimeVersion).toBe(SCENE_TEMPLATE_RUNTIME_VERSION);
    }

    expect(refreshRes.skippedClips).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          clipId: 'clip-locked',
          reason: 'locked',
          templateId: 'principle_formula_stage',
        }),
        expect.objectContaining({
          clipId: 'clip-invalid-props',
          reason: 'invalid_props',
          templateId: 'principle_token_stream',
        }),
      ]),
    );
    expect(
      refreshRes.skippedClips.find((s) => s.clipId === 'clip-invalid-props')?.message,
    ).toContain('producer');
    expect(refreshRes.unidentifiedClips).toEqual([
      expect.objectContaining({ clipId: 'clip-unidentified', path: mysteryPath }),
    ]);

    if (!refreshRes.card) throw new Error('预期生成刷新修改卡');
    editor.review(refreshRes.card.cardId, 'accept');

    const diskWork = WorkDocumentSchema.parse(
      JSON.parse(readFileSync(join(dir, 'linetest.json'), 'utf8')),
    );
    const updatedDist = diskWork.tracks
      .flatMap((t) => t.clips)
      .find((c) => c.id === 'clip-staged-legacy');
    expect(updatedDist?.takes).toHaveLength(2);
    expect(updatedDist?.takes.some((t) => t.id === 'orig-dist')).toBe(true);
    const activeDistTake = updatedDist?.takes.find((t) => t.id === updatedDist.activeTakeId);
    expect(activeDistTake?.payload.kind).toBe('custom_scene');
    if (activeDistTake?.payload.kind === 'custom_scene') {
      expect(activeDistTake.payload.path).toMatch(/^scenes\/principle_distribution_compare-/);
      expect(activeDistTake.payload.templateId).toBe('principle_distribution_compare');
      expect(activeDistTake.payload.props).toEqual(distPropsStaged);
      const promotedCode = readFileSync(join(dir, activeDistTake.payload.path), 'utf8');
      expect(parseSceneTemplateHeader(promotedCode)).toEqual({
        templateId: 'principle_distribution_compare',
        runtimeVersion: SCENE_TEMPLATE_RUNTIME_VERSION,
      });
    }

    editor.command({ type: 'switch_take', clipId: 'clip-staged-legacy', takeId: 'orig-dist' });
    expect(
      repo.work.tracks.flatMap((t) => t.clips).find((c) => c.id === 'clip-staged-legacy')
        ?.activeTakeId,
    ).toBe('orig-dist');
  });

  it('支持 clipIds 范围过滤、元素级锁跳过、supersedesCardId 取代旧卡及无刷新目标不产生空卡', async () => {
    const { dir, repo, log, editor, queue } = createTestWork();
    const mainTrack = repo.work.tracks.find((t) => t.kind === 'main');
    if (!mainTrack) throw new Error('缺少主画面轨');
    mkdirSync(join(dir, 'scenes'), { recursive: true });

    const sweepBuilt = buildSceneTemplate('principle_param_sweep');
    const v2SweepPath = 'scenes/principle_param_sweep-v2.ts';
    writeFileSync(
      join(dir, v2SweepPath),
      `${formatSceneTemplateHeader('principle_param_sweep', 2)}\n${stripSceneTemplateHeader(sweepBuilt.code)}`,
      'utf8',
    );

    const timelineBuilt = buildSceneTemplate('principle_timeline_bars');
    const elemLockedPath = 'scenes/principle_timeline_bars-v1.ts';
    writeFileSync(join(dir, elemLockedPath), stripSceneTemplateHeader(timelineBuilt.code), 'utf8');

    const currentStage = buildSceneTemplate('canvas_chapter_title');
    const currentStagePath = 'scenes/canvas_chapter_title-cur.ts';
    writeFileSync(join(dir, currentStagePath), currentStage.code, 'utf8');

    editor.command(
      [
        makeSceneClip({
          id: 'c-sweep',
          title: '扫描图',
          startTick: 0,
          endTick: 240_000,
          takeId: 't1',
          takeLabel: 'v2',
          path: v2SweepPath,
          props: sweepBuilt.defaultProps,
        }),
        makeSceneClip({
          id: 'c-elem-locked',
          title: '元素锁时间线',
          startTick: 240_000,
          endTick: 480_000,
          takeId: 't1',
          takeLabel: 'old',
          path: elemLockedPath,
          locks: { locked: false, elementIds: ['lane-0'] },
          props: timelineBuilt.defaultProps,
        }),
        makeSceneClip({
          id: 'c-fresh',
          title: '最新片头',
          startTick: 480_000,
          endTick: 660_000,
          takeId: 't1',
          takeLabel: '当前版本',
          path: currentStagePath,
          templateId: 'canvas_chapter_title',
          props: currentStage.defaultProps,
        }),
      ].map((clip) => ({ type: 'add_clip' as const, trackId: mainTrack.id, clip })),
    );

    const emptyRes = SceneBranches.refresh_templates.output.parse(
      await videoTool({
        editor,
        queue,
        frames: unavailableFrames,
        name: 'propose_scene',
        input: { kind: 'refresh_templates', clipIds: ['c-fresh', 'c-elem-locked'] },
        request: new AbortController().signal,
      }),
    );
    expect(emptyRes.card).toBeUndefined();
    expect(emptyRes.refreshedClips).toEqual([]);
    expect(emptyRes.skippedClips).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ clipId: 'c-fresh', reason: 'up_to_date' }),
        expect.objectContaining({ clipId: 'c-elem-locked', reason: 'locked' }),
      ]),
    );

    const first = SceneBranches.refresh_templates.output.parse(
      await videoTool({
        editor,
        queue,
        frames: unavailableFrames,
        name: 'propose_scene',
        input: { kind: 'refresh_templates', summary: '第一次刷新', clipIds: ['c-sweep'] },
        request: new AbortController().signal,
      }),
    );
    if (!first.card) throw new Error('预期生成第一张刷新卡');
    expect(first.refreshedClips[0]).toMatchObject({
      fromVersion: 2,
      toVersion: SCENE_TEMPLATE_RUNTIME_VERSION,
    });
    const firstStaged = first.stagingScenePaths[0];
    expect(firstStaged && existsSync(join(dir, firstStaged))).toBe(true);

    const second = SceneBranches.refresh_templates.output.parse(
      await videoTool({
        editor,
        queue,
        frames: unavailableFrames,
        name: 'propose_scene',
        input: {
          kind: 'refresh_templates',
          summary: '第二次刷新取代旧卡',
          clipIds: ['c-sweep'],
          supersedesCardId: first.card.cardId,
        },
        request: new AbortController().signal,
      }),
    );
    if (!second.card) throw new Error('预期生成第二张刷新卡');
    expect(second.card.supersedesCardId).toBe(first.card.cardId);
    const oldCardRecord = log.card(first.card.cardId).card;
    expect(oldCardRecord.status).toBe('superseded');
    expect(oldCardRecord.supersededByCardId).toBe(second.card.cardId);
    expect(firstStaged && existsSync(join(dir, firstStaged))).toBe(false);

    const fakeInspector = {
      inspect: vi.fn().mockResolvedValue({
        frames: [
          { frameIndex: 0, image: { mimeType: 'image/png', data: 'iVBORw0KGgo=' }, issues: [] },
        ],
      }),
    };
    const beforeInspect = (await videoTool({
      editor,
      queue,
      frames: fakeInspector,
      name: 'preview',
      input: { mode: 'frames', frameIndices: [0], aspectRatio: '16:9' },
      request: new AbortController().signal,
    })) as ReturnType<typeof PreviewBranches.frames.output.parse>;
    expect(beforeInspect.templateNotice).toContain('2 个模板可刷新');

    const cardInspect = (await videoTool({
      editor,
      queue,
      frames: fakeInspector,
      name: 'preview',
      input: { mode: 'frames', frameIndices: [0], aspectRatio: '16:9', cardId: second.card.cardId },
      request: new AbortController().signal,
    })) as ReturnType<typeof PreviewBranches.frames.output.parse>;
    expect(cardInspect.templateNotice).toContain('1 个模板可刷新');

    await expect(
      videoTool({
        editor,
        queue,
        frames: unavailableFrames,
        name: 'propose_scene',
        input: { kind: 'refresh_templates', clipIds: ['missing-clip'] },
        request: new AbortController().signal,
      }),
    ).rejects.toThrow('找不到目标片段：missing-clip');

    const audit = auditWorkSceneTemplates(repo.work, dir);
    expect(audit.outdated).toHaveLength(2);
    expect(formatOutdatedTemplatesNotice(audit.outdated)).toContain('2 个模板可刷新');
  });
});

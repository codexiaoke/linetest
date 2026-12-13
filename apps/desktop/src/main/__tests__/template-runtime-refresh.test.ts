import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SceneBranches,
  PreviewBranches,
  ClipSchema,
  formatSceneTemplateHeader,
  parseSceneTemplateHeader,
  SCENE_TEMPLATE_IDS,
  SCENE_TEMPLATE_RUNTIME_VERSION,
  stripSceneTemplateHeader,
  WorkDocumentSchema,
  type SceneTemplateId,
} from '@linetest/contracts';
import { JobQueue } from '../job-queue.js';
import { coreDomain, unavailableFrames } from '../ports.js';
import { runExportPreflight } from '../export-preflight.js';
import { buildSceneTemplate } from '../scene-templates.js';
import { SessionLog } from '../session-log.js';
import {
  auditWorkSceneTemplates,
  formatOutdatedTemplatesNotice,
  inspectSceneTemplateSource,
} from '../template-versioning.js';
import { videoTool } from '../video-tools.js';
import { WorkEditor } from '../work-editor.js';
import { WorkRepository } from '../work-repository.js';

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

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * 模板渲染源码内容哈希与 `SCENE_TEMPLATE_RUNTIME_VERSION` 联动守护。
 * 若任一模板渲染正文哈希相对记录值发生变化而版本号未递增，立刻失败并提示递增版本号。
 */
function assertTemplateRuntimeVersionSynced(
  currentVersion: number,
  recordedVersion: number,
  currentHashes: Readonly<Record<SceneTemplateId, string>>,
  recordedHashes: Readonly<Record<SceneTemplateId, string>>,
): void {
  const changed: string[] = [];
  for (const id of SCENE_TEMPLATE_IDS) {
    const actual = currentHashes[id];
    const expected = recordedHashes[id];
    if (actual !== expected) {
      changed.push(`${id} (${actual})`);
    }
  }
  if (changed.length > 0 && currentVersion <= recordedVersion) {
    throw new Error(
      `模板渲染源码内容已变更（${changed.join('、')}），但 SCENE_TEMPLATE_RUNTIME_VERSION 仍为 ${currentVersion} 未递增！请先递增 packages/contracts/src/scene-template-meta.ts 中的 SCENE_TEMPLATE_RUNTIME_VERSION，再同步更新本单测中的版本与内容哈希快照。`,
    );
  }
  if (changed.length > 0) {
    throw new Error(
      `SCENE_TEMPLATE_RUNTIME_VERSION 已递增至 ${currentVersion}，请同步更新本单测中的 RECORDED_TEMPLATE_RUNTIME_VERSION 与 RECORDED_TEMPLATE_BODY_HASHES（变更项：${changed.join('、')}）。`,
    );
  }
  if (currentVersion !== recordedVersion) {
    throw new Error(
      `SCENE_TEMPLATE_RUNTIME_VERSION（${currentVersion}）与单测记录版本（${recordedVersion}）不一致，请核对同步。`,
    );
  }
}

const RECORDED_TEMPLATE_RUNTIME_VERSION = 4;

const RECORDED_TEMPLATE_BODY_HASHES: Readonly<Record<SceneTemplateId, string>> = {
  overlay_news_bug: '633383b3b8c2c9551e82b587433c4d12f762c18d62e746da0dd00de9ebef2ba4',
  overlay_news_ticker: '0f9ac265a1e6cc9e7a329419f94876f30780fb8936ee917e67946e5f75ca70b7',
  overlay_part_callout: '86503b45a151154205e76cd312fbed7aa0e06c3e9e3d21e68c150b706c51dd6e',
  overlay_spec_card: '55169aace82d5303ed5cf67d475ef8baebbc82ad01046d59bb6daa4ac0dc991f',
  overlay_quote_card: '62df95ea308b090d8b3fb890f772e1cf1e1541efcb2cb69ace0642736167794b',
  overlay_price_tag: '367e578050243bfebb96a6a18295ba74f04fb7ec39478608df261b7a98c44f04',
  overlay_phone_mockup: '07967e32c3d9f8ba7789be3472c72df21dffa5f1ecf496d3193fb2b10ec9d7f3',
  overlay_laptop_mockup: '7fc82d11c4ca7e62f4dea04a80e64b174d97daa65098ed81b7cc290e67e263c8',
  overlay_split_screen: 'ee3427ab20f9b187f5f85b26d986e33523df598c1f52d0091096d6f0ebf3db1c',
  overlay_picture_in_picture: 'eee0e985fce8bd8e08bb27b0886ae6542e513b4e339521730d2b6187095983ad',
  overlay_keyword_pop: '7e0cbdf5bd1db2f4d27cd107d3066d8de27327aceb3bfca22e3ac3c3979c1c9d',
  overlay_talking_callout: 'da78adf349cf0de348fc9a429a433efa51b6f9183fc1c2171de587d0af334e6e',
  overlay_vlog_title: '7b8d387e1ed6e99efa8e64242994b5b8ee42d2eaa6dd8aaee1c0f649bbfb0e7b',
  overlay_location_stamp: 'bea7dad6945053c5a4dd715419d90760a0e5323174567b42aca7a80f8183e23e',
  overlay_letterbox_caption: '521e28c8d3ff09c2f56561896de9b5396b79d6aebfeeca187c33ad2cb70b2771',
  overlay_camera_rec: 'd3854fc095643233d292dd57b032dd002eeee5b2f0aada513bc08ea037172e0d',
  overlay_polaroid_note: '55dede7e23984f9e8c2ae86bf139ff58a65e096bfa9604aac20380ab4f2c4141',
  overlay_chapter_card: 'f341eec4617ef94a83a118fe7f71eb358716425721993a61cf87b37e1ef88cc4',
  three_hero_stage: 'c9f89ab581e1ce514edf39cb979940e0368c7683de825f97d46d6c0a95bcead2',
  canvas_blueprint_orbit: 'eb4530683a197bc6479fa27bdfb942c9f87cb5e0a3b5c5b17a4f2113ca2a8001',
  canvas_corkboard_stage: '71e9ce34014e69d7c09b828b4a18cea881b668e83937219e247fec793fbd1915',
  canvas_wish_pond_stage: '40473c17d4b9dcb258dbb284046f19ec588ddd268aba1c1395996b1349246929',
  canvas_chapter_title: 'e252612944fdb9f0891eb87547630d4ef16e5b7fb0f795aeaccd5063b689b1f3',
  canvas_metric_hero: '35b89eb3106b3539cb3de73cfc1ca680b7816d5c92a62306676e9b50a404db82',
  canvas_flow_pipeline: '0771f39056406f3c19a80b8b28ae885ab7632fb115a6d3f4fe8a1e04553f736b',
  principle_token_stream: '047c5150dac3d7d47fa49b267b1da2f81aa856319790167413ce9f70fdf5d51f',
  principle_formula_stage: '944a0e164a58e99e881885b34acc0afc67d6d36591f8bbdeef2c86812ed8974d',
  principle_matrix_grid: '5c515919e7d2864f38e28e1a2c3e66bf530c0cfec7f3b38b09e7345e8933fa8c',
  principle_distribution_compare:
    '5031dafd747a77a4ce511d1c492780f776f7c963d0197912377066aaf20cd717',
  principle_param_sweep: 'a73f056c8154a0a8c29f0c486a60bfc8e4ac17dcdc6f0185e395b3f4ce7c76ae',
  principle_timeline_bars: 'ea69d44c770e58f6b856f10d14d47e392868e21a36c33b93aec26edde82000f5',
};

afterEach(() => {
  while (queues.length) queues.pop()?.close();
  while (repos.length) repos.pop()?.close();
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('原理与舞台模板运行时版本标记与一键刷新', () => {
  it('全部内置模板均在源码首行写入标准 @linetest-template 版本标记，并可精确解析与剥离', () => {
    for (const id of SCENE_TEMPLATE_IDS) {
      const built = buildSceneTemplate(id);
      const firstLine = built.code.split('\n', 1)[0];
      expect(firstLine).toBe(formatSceneTemplateHeader(id, SCENE_TEMPLATE_RUNTIME_VERSION));
      expect(parseSceneTemplateHeader(built.code)).toEqual({
        templateId: id,
        runtimeVersion: SCENE_TEMPLATE_RUNTIME_VERSION,
      });
      const stripped = stripSceneTemplateHeader(built.code);
      expect(parseSceneTemplateHeader(stripped)).toBeNull();
      expect(stripped.length).toBeGreaterThan(100);
    }
  });

  it('模板源码内容哈希快照守护：源码变更而未递增 SCENE_TEMPLATE_RUNTIME_VERSION 时必须失败', () => {
    const currentHashes = Object.fromEntries(
      SCENE_TEMPLATE_IDS.map((id) => [
        id,
        sha256(stripSceneTemplateHeader(buildSceneTemplate(id).code)),
      ]),
    ) as Record<SceneTemplateId, string>;

    assertTemplateRuntimeVersionSynced(
      SCENE_TEMPLATE_RUNTIME_VERSION,
      RECORDED_TEMPLATE_RUNTIME_VERSION,
      currentHashes,
      RECORDED_TEMPLATE_BODY_HASHES,
    );

    // 验证守护逻辑自身：模拟某模板正文哈希变化但版本号未递增 -> 必须报出递增提醒。
    const mutatedHashes: Record<SceneTemplateId, string> = {
      ...currentHashes,
      principle_matrix_grid: 'deadbeef'.repeat(8),
    };
    expect(() =>
      assertTemplateRuntimeVersionSynced(
        RECORDED_TEMPLATE_RUNTIME_VERSION,
        RECORDED_TEMPLATE_RUNTIME_VERSION,
        mutatedHashes,
        currentHashes,
      ),
    ).toThrow(/SCENE_TEMPLATE_RUNTIME_VERSION.*未递增/);

    // 版本号递增后若快照未同步，提示更新快照而不是误报未递增。
    expect(() =>
      assertTemplateRuntimeVersionSynced(
        RECORDED_TEMPLATE_RUNTIME_VERSION + 1,
        RECORDED_TEMPLATE_RUNTIME_VERSION,
        mutatedHashes,
        currentHashes,
      ),
    ).toThrow(/同步更新本单测中的 RECORDED_TEMPLATE_RUNTIME_VERSION/);
  });

  it('旧版无标记源码可可靠识别为对应模板，纯手写画面零误判，无法识别的疑似模板归入 unidentified', () => {
    for (const id of SCENE_TEMPLATE_IDS) {
      const legacyCode = stripSceneTemplateHeader(buildSceneTemplate(id).code);
      // 即便旧作品曾被重命名为非模板前缀路径，源码结构特征仍可可靠识别
      const inspected = inspectSceneTemplateSource(
        { path: 'scenes/legacy-renamed.ts' },
        legacyCode,
      );
      expect(inspected, id).toEqual({
        status: 'outdated',
        templateId: id,
        runtimeVersion: null,
        detectedBy: 'legacy_signature',
      });
    }

    // 带旧版本号（@1）的源码识别为 header 检测到的 outdated
    const v1Code = `${formatSceneTemplateHeader('principle_matrix_grid', 1)}\n${stripSceneTemplateHeader(buildSceneTemplate('principle_matrix_grid').code)}`;
    expect(
      inspectSceneTemplateSource({ path: 'scenes/principle_matrix_grid-1.ts' }, v1Code),
    ).toEqual({
      status: 'outdated',
      templateId: 'principle_matrix_grid',
      runtimeVersion: 1,
      detectedBy: 'header',
    });

    // 普通手写自定义画面绝不被误判为模板
    expect(
      inspectSceneTemplateSource(
        { path: 'scenes/custom-wave.ts' },
        'export function renderFrame(ctx) { ctx.clear(ctx.theme.background); }',
      ),
    ).toEqual({ status: 'not_template' });

    // 含原理底座但正文被魔改无法唯一识别 -> unidentified
    expect(
      inspectSceneTemplateSource(
        { path: 'scenes/act-mystery.ts' },
        '// === Linetest 原理模板共享底座 ===\nexport function renderFrame(ctx) {}',
      ).status,
    ).toBe('unidentified');

    // 头部声明未知模板 ID -> unidentified
    expect(
      inspectSceneTemplateSource(
        { path: 'scenes/future.ts' },
        '// @linetest-template principle_quantum_gate@1\nexport function renderFrame() {}',
      ).status,
    ).toBe('unidentified');

    // 文件名前缀与源码特征冲突 -> unidentified
    const formulaLegacy = stripSceneTemplateHeader(
      buildSceneTemplate('principle_formula_stage').code,
    );
    expect(
      inspectSceneTemplateSource(
        { path: 'scenes/principle_matrix_grid-conflict.ts' },
        formulaLegacy,
      ).status,
    ).toBe('unidentified');
  });

  it('propose_scene(refresh_templates) 合并刷新多个落后片段（含 stages）为一张修改卡，跳过锁定/不兼容/无法识别片段，且遵守修改卡铁律', async () => {
    const { dir, repo, editor, queue } = createTestWork();
    const mainTrack = repo.work.tracks.find((t) => t.kind === 'main');
    if (!mainTrack) throw new Error('缺少主画面轨');

    mkdirSync(join(dir, 'scenes'), { recursive: true });

    // 片段 1：旧版无标记多阶段 stages 原理模板（模拟旧作品 ep4 第 3 幕）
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
    const legacyDistCode = stripSceneTemplateHeader(
      buildSceneTemplate('principle_distribution_compare', distPropsStaged).code,
    );
    writeFileSync(join(dir, legacyDistPath), legacyDistCode, 'utf8');

    // 片段 2：带旧版本标记 @1 的矩阵网格模板
    const matrixBuilt = buildSceneTemplate('principle_matrix_grid');
    const v1MatrixPath = 'scenes/principle_matrix_grid-v1.ts';
    const v1MatrixCode = `${formatSceneTemplateHeader('principle_matrix_grid', 1)}\n${stripSceneTemplateHeader(matrixBuilt.code)}`;
    writeFileSync(join(dir, v1MatrixPath), v1MatrixCode, 'utf8');

    // 片段 3：已定稿锁定的旧版公式模板 -> 必须跳过（locked）
    const formulaBuilt = buildSceneTemplate('principle_formula_stage');
    const lockedFormulaPath = 'scenes/principle_formula_stage-locked.ts';
    writeFileSync(
      join(dir, lockedFormulaPath),
      stripSceneTemplateHeader(formulaBuilt.code),
      'utf8',
    );

    // 片段 4：旧版 Token 模板但 props 不再通过当前 schema（缺 producer）-> 必须跳过（invalid_props）
    const tokenBuilt = buildSceneTemplate('principle_token_stream');
    const invalidTokenPath = 'scenes/principle_token_stream-bad.ts';
    writeFileSync(join(dir, invalidTokenPath), stripSceneTemplateHeader(tokenBuilt.code), 'utf8');

    // 片段 5：疑似旧版模板但无法可靠识别 -> 归入 unidentifiedClips
    const mysteryPath = 'scenes/principle_mystery-old.ts';
    writeFileSync(
      join(dir, mysteryPath),
      '// === Linetest 原理模板共享底座 ===\nexport function renderFrame(ctx) { ctx.clear(ctx.theme.background); }\n',
      'utf8',
    );

    // 片段 6：已是当前最新版本的参数扫描模板 -> 无需刷新
    const sweepBuilt = buildSceneTemplate('principle_param_sweep');
    const freshSweepPath = 'scenes/principle_param_sweep-current.ts';
    writeFileSync(join(dir, freshSweepPath), sweepBuilt.code, 'utf8');

    // 片段 7：普通手写自定义画面 -> 绝不被误判
    const handWrittenPath = 'scenes/custom-handwritten.ts';
    writeFileSync(
      join(dir, handWrittenPath),
      'export function renderFrame(ctx) { ctx.clear(ctx.theme.background); }\n',
      'utf8',
    );

    editor.command([
      {
        type: 'add_clip',
        trackId: mainTrack.id,
        clip: ClipSchema.parse({
          id: 'clip-staged-legacy',
          title: '第3幕 分布对比',
          range: { startTick: 0, endTick: 480_000 },
          activeTakeId: 'orig-dist',
          takes: [
            {
              id: 'orig-dist',
              label: '旧分布图',
              payload: {
                kind: 'custom_scene',
                path: legacyDistPath,
                runtime: 'canvas2d',
                props: distPropsStaged,
              },
            },
          ],
        }),
      },
      {
        type: 'add_clip',
        trackId: mainTrack.id,
        clip: ClipSchema.parse({
          id: 'clip-matrix-v1',
          title: '第6幕 因果掩码',
          range: { startTick: 480_000, endTick: 840_000 },
          activeTakeId: 'orig-matrix',
          takes: [
            {
              id: 'orig-matrix',
              label: '旧矩阵图',
              payload: {
                kind: 'custom_scene',
                path: v1MatrixPath,
                runtime: 'canvas2d',
                templateId: 'principle_matrix_grid',
                props: matrixBuilt.defaultProps,
              },
            },
          ],
        }),
      },
      {
        type: 'add_clip',
        trackId: mainTrack.id,
        clip: ClipSchema.parse({
          id: 'clip-locked',
          title: '已锁公式幕',
          range: { startTick: 840_000, endTick: 1_080_000 },
          activeTakeId: 'orig-formula',
          locks: { locked: true, elementIds: [] },
          takes: [
            {
              id: 'orig-formula',
              label: '旧公式',
              payload: {
                kind: 'custom_scene',
                path: lockedFormulaPath,
                runtime: 'canvas2d',
                props: formulaBuilt.defaultProps,
              },
            },
          ],
        }),
      },
      {
        type: 'add_clip',
        trackId: mainTrack.id,
        clip: ClipSchema.parse({
          id: 'clip-invalid-props',
          title: '旧参数失效幕',
          range: { startTick: 1_080_000, endTick: 1_320_000 },
          activeTakeId: 'orig-token',
          takes: [
            {
              id: 'orig-token',
              label: '旧 Token 流',
              payload: {
                kind: 'custom_scene',
                path: invalidTokenPath,
                runtime: 'canvas2d',
                props: {
                  title: '缺少必填字段',
                  tokens: [{ text: '词', state: 'accepted' }],
                },
              },
            },
          ],
        }),
      },
      {
        type: 'add_clip',
        trackId: mainTrack.id,
        clip: ClipSchema.parse({
          id: 'clip-unidentified',
          title: '未知模板幕',
          range: { startTick: 1_320_000, endTick: 1_560_000 },
          activeTakeId: 'orig-mystery',
          takes: [
            {
              id: 'orig-mystery',
              label: '魔改旧模板',
              payload: {
                kind: 'custom_scene',
                path: mysteryPath,
                runtime: 'canvas2d',
                props: {},
              },
            },
          ],
        }),
      },
      {
        type: 'add_clip',
        trackId: mainTrack.id,
        clip: ClipSchema.parse({
          id: 'clip-current',
          title: '最新参数扫描幕',
          range: { startTick: 1_560_000, endTick: 1_800_000 },
          activeTakeId: 'orig-sweep',
          takes: [
            {
              id: 'orig-sweep',
              label: '最新扫描图',
              payload: {
                kind: 'custom_scene',
                path: freshSweepPath,
                runtime: 'canvas2d',
                templateId: 'principle_param_sweep',
                props: sweepBuilt.defaultProps,
              },
            },
          ],
        }),
      },
      {
        type: 'add_clip',
        trackId: mainTrack.id,
        clip: ClipSchema.parse({
          id: 'clip-handwritten',
          title: '手写动效幕',
          range: { startTick: 1_800_000, endTick: 2_040_000 },
          activeTakeId: 'orig-hand',
          takes: [
            {
              id: 'orig-hand',
              label: '手写',
              payload: {
                kind: 'custom_scene',
                path: handWrittenPath,
                runtime: 'canvas2d',
                props: {},
              },
            },
          ],
        }),
      },
    ]);

    const manifestBefore = readFileSync(join(dir, 'linetest.json'), 'utf8');

    // 预检应对落后模板给出非阻塞提醒（ok 仍为 true）
    const preflightBefore = await runExportPreflight(repo.work, dir, ['16:9']);
    expect(preflightBefore.ok).toBe(true);
    const outdatedWarning = preflightBefore.issues.find((i) => i.category === 'outdated_template');
    expect(outdatedWarning).toBeDefined();
    expect(outdatedWarning?.severity).toBe('warning');
    expect(outdatedWarning?.message).toContain('4 个模板可刷新');

    // 调用刷新工具：应生成一张包含 clip-staged-legacy 和 clip-matrix-v1 的修改卡
    const refreshRes = SceneBranches.refresh_templates.output.parse(
      await videoTool(
        editor,
        queue,
        unavailableFrames,
        'propose_scene',
        { kind: 'refresh_templates' },
        new AbortController().signal,
      ),
    );

    // 修改卡铁律：未接受前 linetest.json 绝不改变
    expect(readFileSync(join(dir, 'linetest.json'), 'utf8')).toBe(manifestBefore);

    expect(refreshRes.card).toBeDefined();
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

    // 单张修改卡内包含每个片段的 add_take + switch_take（共 4 条命令）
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

    // 锁定与不兼容 props 均被跳过并附带中文原因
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
    const invalidSkip = refreshRes.skippedClips.find((s) => s.clipId === 'clip-invalid-props');
    expect(invalidSkip?.message).toContain('producer');

    // 无法识别的疑似模板被如实列出
    expect(refreshRes.unidentifiedClips).toEqual([
      expect.objectContaining({
        clipId: 'clip-unidentified',
        path: mysteryPath,
      }),
    ]);

    // 接受修改卡：文件转正、切到新 take、保留旧 take 与完整 stages props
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

    // 切回旧 take 仍可无损恢复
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

    editor.command([
      {
        type: 'add_clip',
        trackId: mainTrack.id,
        clip: ClipSchema.parse({
          id: 'c-sweep',
          title: '扫描图',
          range: { startTick: 0, endTick: 240_000 },
          activeTakeId: 't1',
          takes: [
            {
              id: 't1',
              label: 'v2',
              payload: {
                kind: 'custom_scene',
                path: v2SweepPath,
                runtime: 'canvas2d',
                props: sweepBuilt.defaultProps,
              },
            },
          ],
        }),
      },
      {
        type: 'add_clip',
        trackId: mainTrack.id,
        clip: ClipSchema.parse({
          id: 'c-elem-locked',
          title: '元素锁时间线',
          range: { startTick: 240_000, endTick: 480_000 },
          activeTakeId: 't1',
          locks: { locked: false, elementIds: ['lane-0'] },
          takes: [
            {
              id: 't1',
              label: 'old',
              payload: {
                kind: 'custom_scene',
                path: elemLockedPath,
                runtime: 'canvas2d',
                props: timelineBuilt.defaultProps,
              },
            },
          ],
        }),
      },
      {
        type: 'add_clip',
        trackId: mainTrack.id,
        clip: ClipSchema.parse({
          id: 'c-fresh',
          title: '最新片头',
          range: { startTick: 480_000, endTick: 660_000 },
          activeTakeId: 't1',
          takes: [
            {
              id: 't1',
              label: '当前版本',
              payload: {
                kind: 'custom_scene',
                path: currentStagePath,
                runtime: 'canvas2d',
                templateId: 'canvas_chapter_title',
                props: currentStage.defaultProps,
              },
            },
          ],
        }),
      },
    ]);

    // 1. 仅传已最新片段 + 元素锁定片段 -> 0 刷新，不产生空卡
    const emptyRes = SceneBranches.refresh_templates.output.parse(
      await videoTool(
        editor,
        queue,
        unavailableFrames,
        'propose_scene',
        { kind: 'refresh_templates', clipIds: ['c-fresh', 'c-elem-locked'] },
        new AbortController().signal,
      ),
    );
    expect(emptyRes.card).toBeUndefined();
    expect(emptyRes.refreshedClips).toEqual([]);
    expect(emptyRes.skippedClips).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ clipId: 'c-fresh', reason: 'up_to_date' }),
        expect.objectContaining({ clipId: 'c-elem-locked', reason: 'locked' }),
      ]),
    );

    // 2. 先生成第一张刷新卡
    const first = SceneBranches.refresh_templates.output.parse(
      await videoTool(
        editor,
        queue,
        unavailableFrames,
        'propose_scene',
        { kind: 'refresh_templates', summary: '第一次刷新', clipIds: ['c-sweep'] },
        new AbortController().signal,
      ),
    );
    if (!first.card) throw new Error('预期生成第一张刷新卡');
    expect(first.refreshedClips[0]).toMatchObject({
      fromVersion: 2,
      toVersion: SCENE_TEMPLATE_RUNTIME_VERSION,
    });
    const firstStaged = first.stagingScenePaths[0];
    expect(firstStaged && existsSync(join(dir, firstStaged))).toBe(true);

    // 3. 传入 supersedesCardId 取代第一张刷新卡
    const second = SceneBranches.refresh_templates.output.parse(
      await videoTool(
        editor,
        queue,
        unavailableFrames,
        'propose_scene',
        {
          kind: 'refresh_templates',
          summary: '第二次刷新取代旧卡',
          clipIds: ['c-sweep'],
          supersedesCardId: first.card.cardId,
        },
        new AbortController().signal,
      ),
    );
    if (!second.card) throw new Error('预期生成第二张刷新卡');
    expect(second.card.supersedesCardId).toBe(first.card.cardId);
    const oldCardRecord = log.card(first.card.cardId).card;
    expect(oldCardRecord.status).toBe('superseded');
    expect(oldCardRecord.supersededByCardId).toBe(second.card.cardId);
    expect(firstStaged && existsSync(join(dir, firstStaged))).toBe(false);

    // 4. preview(frames) 正式作品时附带 templateNotice；查待审刷新卡投影（且仅刷新了 c-sweep，c-elem-locked 仍落后）仍正确反映投影状态
    const fakeInspector = {
      inspect: vi.fn().mockResolvedValue({
        frames: [
          { frameIndex: 0, image: { mimeType: 'image/png', data: 'iVBORw0KGgo=' }, issues: [] },
        ],
      }),
    };
    const beforeInspect = (await videoTool(
      editor,
      queue,
      fakeInspector,
      'preview',
      { mode: 'frames', frameIndices: [0], aspectRatio: '16:9' },
      new AbortController().signal,
    )) as ReturnType<typeof PreviewBranches.frames.output.parse>;
    expect(beforeInspect.templateNotice).toContain('2 个模板可刷新');

    const cardInspect = (await videoTool(
      editor,
      queue,
      fakeInspector,
      'preview',
      { mode: 'frames', frameIndices: [0], aspectRatio: '16:9', cardId: second.card.cardId },
      new AbortController().signal,
    )) as ReturnType<typeof PreviewBranches.frames.output.parse>;
    // 在该卡投影下 c-sweep 已刷新至最新，仅剩 c-elem-locked 1 个落后模板
    expect(cardInspect.templateNotice).toContain('1 个模板可刷新');

    // 5. 传入不存在的 clipId 时给出明确中文报错
    await expect(
      videoTool(
        editor,
        queue,
        unavailableFrames,
        'propose_scene',
        { kind: 'refresh_templates', clipIds: ['missing-clip'] },
        new AbortController().signal,
      ),
    ).rejects.toThrow('找不到目标片段：missing-clip');

    // 6. auditWorkSceneTemplates 与 formatOutdatedTemplatesNotice 在超过 3 个落后模板时截断展示
    const audit = auditWorkSceneTemplates(repo.work, dir);
    expect(audit.outdated).toHaveLength(2);
    expect(formatOutdatedTemplatesNotice(audit.outdated)).toContain('2 个模板可刷新');
  });
});

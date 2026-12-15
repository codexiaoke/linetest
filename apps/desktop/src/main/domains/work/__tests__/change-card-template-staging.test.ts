import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SceneBranches, formatShortCardId } from '@linetest/contracts';
import {
  VALID_SVG_SCENE,
  cleanupDirs,
  createLifecycleHarness,
  findWorkClip,
} from './change-card-lifecycle-helpers.js';

const dirs: string[] = [];
const createHarness = (workId?: string) => createLifecycleHarness(dirs, workId);

afterEach(() => cleanupDirs(dirs));

async function verifyTemplateCancelCleanup(harness: ReturnType<typeof createHarness>) {
  const { dir, repo, log, editor, call } = harness;
  const stagingDir = join(dir, 'scenes/.staging');
  const snapshotsDir = join(dir, '.linetest/staged-snapshots');
  const takesBeforeCancel = findWorkClip(repo.work, 'main', 'intro')?.takes.length ?? 0;

  const toReject = SceneBranches.template.output.parse(
    await call('propose_scene', {
      kind: 'template',
      summary: '待拒绝替换',
      clipId: 'intro',
      templateId: 'canvas_chapter_title',
    }),
  );
  expect(existsSync(join(dir, toReject.stagingPath))).toBe(true);
  editor.review(toReject.card.cardId, 'reject');
  expect(existsSync(join(dir, toReject.stagingPath))).toBe(false);

  const toWithdraw = SceneBranches.template.output.parse(
    await call('propose_scene', {
      kind: 'template',
      summary: '待撤回替换',
      clipId: 'intro',
      templateId: 'canvas_chapter_title',
    }),
  );
  expect(existsSync(join(dir, toWithdraw.stagingPath))).toBe(true);
  await call('withdraw_change_card', { cardId: toWithdraw.card.cardId, reason: '改用其他模板' });
  expect(existsSync(join(dir, toWithdraw.stagingPath))).toBe(false);

  const toSupersede = SceneBranches.template.output.parse(
    await call('propose_scene', {
      kind: 'template',
      summary: '初版替换',
      clipId: 'intro',
      templateId: 'canvas_chapter_title',
    }),
  );
  const superseder = SceneBranches.template.output.parse(
    await call('propose_scene', {
      kind: 'template',
      summary: '新版替换取代初版',
      clipId: 'intro',
      templateId: 'canvas_metric_hero',
      supersedesCardId: toSupersede.card.cardId.slice(0, 8),
    }),
  );
  expect(log.card(toSupersede.card.cardId).card.status).toBe('superseded');
  expect(existsSync(join(dir, toSupersede.stagingPath))).toBe(false);
  expect(existsSync(join(dir, superseder.stagingPath))).toBe(true);
  editor.review(superseder.card.cardId, 'reject');
  expect(existsSync(join(dir, superseder.stagingPath))).toBe(false);
  expect(readdirSync(stagingDir)).toEqual([]);
  expect(readdirSync(snapshotsDir)).toEqual([]);
  expect(findWorkClip(repo.work, 'main', 'intro')?.takes.length).toBe(takesBeforeCancel);
}

async function verifyTemplateLockAndTrackRejections(harness: ReturnType<typeof createHarness>) {
  const { editor, call } = harness;
  editor.command({ type: 'lock_clip', clipId: 'screen-demo' });
  await expect(
    call('propose_scene', {
      kind: 'template',
      summary: '替换已锁片段',
      clipId: 'screen-demo',
      templateId: 'canvas_blueprint_orbit',
    }),
  ).rejects.toThrow(/screen-demo.*定稿锁锁定/);

  editor.command({ type: 'lock_clip', clipId: 'intro', elementId: 'card' });
  await expect(
    call('propose_scene', {
      kind: 'template',
      summary: '替换含锁定元素片段',
      clipId: 'intro',
      templateId: 'canvas_blueprint_orbit',
    }),
  ).rejects.toThrow(/定稿锁定元素.*card/);

  await expect(
    call('propose_scene', {
      kind: 'template',
      summary: '替换人声轨片段',
      clipId: 'nar-1',
      templateId: 'canvas_blueprint_orbit',
    }),
  ).rejects.toThrow('模板只能原位替换主画面轨或叠加轨上的片段');
}

async function verifyMainClipReplaceAndUndo(harness: ReturnType<typeof createHarness>) {
  const { dir, repo, editor, call } = harness;
  const mainBefore = findWorkClip(repo.work, 'main', 'intro');
  if (!mainBefore) throw new Error('缺少主画测试片段');
  const mainReplace = SceneBranches.template.output.parse(
    await call('propose_scene', {
      kind: 'template',
      summary: '原位替换片头为公式舞台',
      clipId: 'intro',
      templateId: 'principle_formula_stage',
      props: {
        title: '核心公式',
        terms: [{ text: 'p(x)/q(x)', tone: 'positive' }],
        beats: [0.3, 1.2],
      },
    }),
  );
  expect(mainReplace.card.status).toBe('pending');
  expect(mainReplace.card.commands.map((c) => c.type)).toEqual(['add_take', 'switch_take']);
  expect(existsSync(join(dir, mainReplace.stagingPath))).toBe(true);

  editor.review(mainReplace.card.cardId, 'accept');
  const mainAfter = findWorkClip(repo.work, 'main', 'intro');
  expect(mainAfter?.range).toEqual(mainBefore.range);
  expect(mainAfter?.takes).toHaveLength(2);
  expect(mainAfter?.takes[0]?.id).toBe('take-1');
  expect(mainAfter?.activeTakeId).not.toBe('take-1');
  const newTakeId = mainAfter?.activeTakeId;
  const promotedPath = mainReplace.stagingPath.replace('scenes/.staging/', 'scenes/');
  expect(existsSync(join(dir, mainReplace.stagingPath))).toBe(false);
  expect(existsSync(join(dir, promotedPath))).toBe(true);

  editor.command({ type: 'switch_take', clipId: 'intro', takeId: 'take-1' });
  expect(findWorkClip(repo.work, 'main', 'intro')?.activeTakeId).toBe('take-1');

  editor.history('undo');
  editor.history('undo');
  const mainUndone = findWorkClip(repo.work, 'main', 'intro');
  expect(mainUndone?.takes).toHaveLength(1);
  expect(mainUndone?.activeTakeId).toBe('take-1');

  editor.history('redo');
  const mainRedone = findWorkClip(repo.work, 'main', 'intro');
  expect(mainRedone?.takes).toHaveLength(2);
  expect(mainRedone?.activeTakeId).toBe(newTakeId);
}

describe('模板原位替换与暂存接管生命周期', () => {
  it('模板支持原位替换主画/叠加轨片段、插入叠加轨空位、拒绝锁定/非画面片段，拒绝/撤回/取代与撤销重做均正确', async () => {
    const harness = createHarness('work-template-replace');
    const { repo, editor, call } = harness;
    try {
      // 1. 插入叠加轨（允许与主画轨时间重合）；音频/人声轨仍拒绝
      const overlayInsert = SceneBranches.template.output.parse(
        await call('propose_scene', {
          kind: 'template',
          summary: '在叠加轨插入公式模板',
          templateId: 'principle_formula_stage',
          trackId: 'overlay',
          startTick: 0,
          durationTicks: 120_000,
          props: {
            title: '叠加公式',
            terms: [{ text: 'E = mc^2', tone: 'accent' }],
            beats: [0.2, 1.0],
          },
        }),
      );
      expect(overlayInsert.card.status).toBe('pending');
      editor.review(overlayInsert.card.cardId, 'accept');
      const overlayClipsAfterInsert = repo.work.tracks.find((t) => t.id === 'overlay')?.clips ?? [];
      expect(overlayClipsAfterInsert).toHaveLength(2);
      expect(overlayClipsAfterInsert[1]?.range).toEqual({ startTick: 0, endTick: 120_000 });

      await expect(
        call('propose_scene', {
          kind: 'template',
          summary: '非法插入人声轨',
          templateId: 'canvas_blueprint_orbit',
          trackId: 'voice',
          startTick: 0,
        }),
      ).rejects.toThrow('模板须插入主画面轨或叠加轨');

      // 2. 原位替换主画面轨片段：时间范围不变、保留原 take 可切回、支持 undo/redo
      await verifyMainClipReplaceAndUndo(harness);

      // 3. 原位替换叠加轨片段
      const overlayBefore = findWorkClip(repo.work, 'overlay', 'overlay-badge');
      const overlayReplace = SceneBranches.template.output.parse(
        await call('propose_scene', {
          kind: 'template',
          summary: '原位替换叠加角标',
          clipId: 'overlay-badge',
          templateId: 'canvas_blueprint_orbit',
          takeLabel: '蓝图叠加版',
        }),
      );
      editor.review(overlayReplace.card.cardId, 'accept');
      const overlayAfter = findWorkClip(repo.work, 'overlay', 'overlay-badge');
      expect(overlayAfter?.range).toEqual(overlayBefore?.range);
      expect(overlayAfter?.takes).toHaveLength(2);
      expect(overlayAfter?.takes[1]?.label).toBe('蓝图叠加版');
      expect(overlayAfter?.activeTakeId).toBe(overlayAfter?.takes[1]?.id);

      // 4. 拒绝 / 撤回 / 取代后暂存文件与快照清理干净，且原 clip take 不受影响
      await verifyTemplateCancelCleanup(harness);

      // 5. 锁定片段（整段锁与元素锁）及人声轨片段拒绝原位替换并给中文原因
      await verifyTemplateLockAndTrackRejections(harness);
    } finally {
      repo.close();
    }
  });

  it('propose_timeline_edit 复用待审卡暂存文件时，无 supersedesCardId 报错提示短 ID，传 supersedesCardId 可安全接管', async () => {
    const { dir, repo, log, editor, call } = createHarness('work-staging-takeover');
    try {
      const stagingDir = join(dir, 'scenes/.staging');
      const snapshotsDir = join(dir, '.linetest/staged-snapshots');

      // 1. 场景 A：新卡传 supersedesCardId 接管旧卡暂存文件并接受转正
      const oldCard = SceneBranches.template.output.parse(
        await call('propose_scene', {
          kind: 'template',
          summary: '先暂存到片尾的模板',
          templateId: 'canvas_blueprint_orbit',
          startTick: 360_000,
        }),
      );
      const oldShortId = formatShortCardId(oldCard.card.cardId);

      // 未传 supersedesCardId -> 拒绝，并明确提示可用 supersedesCardId 取代 #xxxxxxxx
      await expect(
        call('propose_timeline_edit', {
          summary: '未取代直接复用暂存文件',
          commands: [
            {
              type: 'add_take',
              clipId: 'intro',
              take: {
                id: 'takeover-1',
                label: '接管版',
                payload: {
                  kind: 'custom_scene',
                  path: oldCard.stagingPath,
                  runtime: 'canvas2d',
                  props: {},
                },
              },
            },
            { type: 'switch_take', clipId: 'intro', takeId: 'takeover-1' },
          ],
          stagingScenePaths: [oldCard.stagingPath],
        }),
      ).rejects.toThrow(
        `暂存文件已关联待审卡 ${oldShortId}，可用 supersedesCardId 取代 ${oldShortId}`,
      );

      // 传入 supersedesCardId -> 允许接管，旧卡转 superseded 且暂存文件保留给新卡
      const takeover = await call('propose_timeline_edit', {
        summary: '取代旧卡并接管其暂存文件到片头',
        supersedesCardId: oldShortId,
        commands: [
          {
            type: 'add_take',
            clipId: 'intro',
            take: {
              id: 'takeover-1',
              label: '接管版',
              payload: {
                kind: 'custom_scene',
                path: oldCard.stagingPath,
                runtime: 'canvas2d',
                props: {},
              },
            },
          },
          { type: 'switch_take', clipId: 'intro', takeId: 'takeover-1' },
        ],
        stagingScenePaths: [oldCard.stagingPath],
      });

      expect(takeover.card.status).toBe('pending');
      expect(takeover.card.supersedesCardId).toBe(oldCard.card.cardId);
      expect(log.card(oldCard.card.cardId).card.status).toBe('superseded');
      expect(existsSync(join(dir, oldCard.stagingPath))).toBe(true);
      expect(readdirSync(snapshotsDir)).toHaveLength(1);

      // 接管后的卡可正常接受并转正到 scenes/
      editor.review(takeover.card.cardId, 'accept');
      const promoted = oldCard.stagingPath.replace('scenes/.staging/', 'scenes/');
      expect(existsSync(join(dir, oldCard.stagingPath))).toBe(false);
      expect(existsSync(join(dir, promoted))).toBe(true);
      expect(readdirSync(snapshotsDir)).toEqual([]);

      // 2. 场景 B：接管后若新卡被拒绝，暂存文件与快照一并彻底清理
      const oldCard2 = await call('propose_custom_scene', {
        summary: '待接管后拒绝的自定义画面',
        clipId: 'intro',
        takeId: 'svg-old-2',
        label: '旧版',
        fileName: 'takeover-reject.ts',
        runtime: 'svg',
        code: VALID_SVG_SCENE,
        props: {},
      });
      const takeover2 = await call('propose_timeline_edit', {
        summary: '接管暂存文件用于叠加轨',
        supersedesCardId: oldCard2.card.cardId,
        commands: [
          {
            type: 'add_take',
            clipId: 'overlay-badge',
            take: {
              id: 'svg-takeover-2',
              label: '接管版 2',
              payload: {
                kind: 'custom_scene',
                path: oldCard2.stagingPath,
                runtime: 'svg',
                props: {},
              },
            },
          },
          { type: 'switch_take', clipId: 'overlay-badge', takeId: 'svg-takeover-2' },
        ],
        stagingScenePaths: [oldCard2.stagingPath],
      });
      expect(existsSync(join(dir, oldCard2.stagingPath))).toBe(true);
      editor.review(takeover2.card.cardId, 'reject');
      expect(existsSync(join(dir, oldCard2.stagingPath))).toBe(false);
      expect(readdirSync(stagingDir)).toEqual([]);
      expect(readdirSync(snapshotsDir)).toEqual([]);
    } finally {
      repo.close();
    }
  });
});

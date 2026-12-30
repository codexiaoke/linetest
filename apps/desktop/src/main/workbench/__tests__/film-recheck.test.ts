import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { VideoToolSchemas, type RationalFps, type VideoToolInput } from '@linetest/contracts';
import { secToTicks, tickToFrameFloor } from '@linetest/core';
import { buildCompactMcpToolResult } from '../../../acp-bridge/compact-tools.js';
import { videoTool } from '../../agent/video-tools/video-tools.js';
import { SessionLog, WorkEditor, WorkRepository } from '../../domains/work/index.js';
import { JobQueue } from '../../infra/job-queue.js';
import { coreDomain, unavailableFrames } from '../../infra/ports.js';
import { planRecheck, prepareRecheck } from '../collaboration/film-recheck.js';

const fps = { numerator: 30, denominator: 1 };
const scope = { rangesSec: [[1, 1.5]], aspectRatio: '16:9' } satisfies NonNullable<
  VideoToolInput<'delegate_task'>['recheck']
>;
const image = { mimeType: 'image/jpeg', data: 'YQ==' };
function sheet(indices: number[], extra: Record<string, unknown> = {}) {
  return {
    mode: 'range',
    aspectRatio: '16:9',
    frames: indices.map((frameIndex) => ({ frameIndex, timeSec: frameIndex / 30, issues: [] })),
    contactSheet: image,
    ...extra,
  };
}
function atFrames(seconds: number[], rate: RationalFps = fps) {
  return seconds.map((time) => tickToFrameFloor(secToTicks(time), rate));
}

it('每处兼看前后和局部，两处一批，三处不丢最后一处。片头片尾只补存在的邻帧', () => {
  const plan = planRecheck(
    {
      ...scope,
      planId: 'plan',
      rangesSec: [
        [0, 0.2],
        [1, 1.5],
        [2, 3],
      ],
    },
    fps,
    90,
  );
  expect(plan.requests).toHaveLength(2);
  const [first, second] = plan.requests.map((args) =>
    VideoToolSchemas.preview_canvas.input.parse(args),
  );
  expect(first?.planId).toBe('plan');
  expect(first?.batch).toHaveLength(4);
  expect(second?.batch).toHaveLength(2);
  const contexts = plan.requests.flatMap((q) =>
    q.batch.flatMap((g) => ('atSec' in g ? [atFrames(g.atSec)] : [])),
  );
  expect(contexts).toEqual([
    [2, 6],
    [29, 37, 45],
    [59, 74],
  ]);
  plan.observe(sheet([0, 2, 5, 6, 59, 60, 74, 89], { planId: 'plan' }));
  expect(plan.notice()).toContain('1–1.5 秒');
  expect(plan.notice()).not.toContain('2–3 秒');
  plan.observe(sheet([29, 30, 37, 44, 45], { planId: 'plan' }));
  expect(plan.notice()).toBe('');
});

it('重复帧、只看一侧、两张远景、路径或无图回执不能替代本次动作证据', () => {
  const plan = planRecheck(scope, fps, 90);
  plan.observe(sheet([29, 30, 30, 31, 44, 89]));
  plan.observe(
    sheet([37, 45], { contactSheet: undefined, previewPath: '.linetest/agent-preview/still.jpg' }),
  );
  expect(plan.notice()).toContain('证据不足');
  plan.observe(sheet([37]));
  expect(plan.notice()).toContain('衔接');
  plan.observe(sheet([45]));
  expect(plan.notice()).toBe('');
});

it.each([{ cardId: 'old' }, { planId: 'old' }, { aspectRatio: '9:16' }])(
  '错投影或画幅占不到本轮的取帧名额 %j',
  (wrong) => {
    const plan = planRecheck(scope, fps, 90);
    plan.observe(sheet([29, 30, 37, 44, 45], wrong));
    plan.observe(sheet([29, 30, 37, 44, 45]));
    expect(plan.notice()).toContain('混用');
  },
);

it('有理帧率衔接帧逐帧回算，极短范围看全，过期时间不能夹到末帧', () => {
  const rate = { numerator: 30000, denominator: 1001 };
  const plan = planRecheck({ ...scope, rangesSec: [[1, 1.03]] }, rate, 120);
  const context = plan.requests[0]?.batch[0];
  expect(context && 'atSec' in context && atFrames(context.atSec, rate)).toEqual([29, 30, 31]);
  plan.observe(sheet([29, 30, 31]));
  expect(plan.notice()).toBe('');
  for (const rangeSec of [
    [4, 5],
    [0.001, 0.002],
    [1, 1.000001],
  ] as [number, number][])
    expect(() => planRecheck({ ...scope, rangesSec: [rangeSec] }, rate, 120)).toThrow(/复查/);
});

it('修改卡回执自动附带 changedRangesSec，经压缩后可直接喂给 prepareRecheck', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-changed-ranges-')));
  let autoAccept = true;
  try {
    const repo = WorkRepository.create(join(root, 'work'), coreDomain.create('改动时段', '16:9'));
    const log = new SessionLog(repo.index, () => {});
    const editor = new WorkEditor({
      repo,
      log,
      domain: coreDomain,
      changed: () => {},
      shouldAutoAccept: () => autoAccept,
    });
    const queue = new JobQueue();
    const signal = new AbortController().signal;
    const code = 'export function renderFrame() { return { html: "<div>ok</div>", css: "" }; }';

    const first = (await videoTool({
      editor,
      queue,
      frames: unavailableFrames,
      name: 'write_scene',
      input: { fileName: 'intro.ts', runtime: 'html', code, atSec: 0, durationSec: 4 },
      request: signal,
    })) as Record<string, unknown>;
    expect(first.changedRangesSec).toEqual([[0, 4]]);
    expect(buildCompactMcpToolResult(first).structuredContent).toMatchObject({
      changedRangesSec: [[0, 4]],
    });
    expect(() =>
      prepareRecheck(editor, { rangesSec: first.changedRangesSec as [number, number][] }),
    ).not.toThrow();

    autoAccept = false;
    const pending = (await videoTool({
      editor,
      queue,
      frames: unavailableFrames,
      name: 'write_scene',
      input: {
        fileName: 'part2.ts',
        runtime: 'html',
        code,
        atSec: 6,
        durationSec: 3,
        plan: '第二段方案',
      },
      request: signal,
    })) as Record<string, unknown>;
    expect(pending.changedRangesSec).toEqual([[6, 9]]);
    const pendingCardId = (pending.card as { cardId: string }).cardId;
    expect(() =>
      prepareRecheck(editor, {
        rangesSec: pending.changedRangesSec as [number, number][],
        cardId: pendingCardId,
      }),
    ).not.toThrow();

    const clipId = first.clipId as string;
    editor.command({ type: 'lock_clip', clipId });
    const blocked = (await videoTool({
      editor,
      queue,
      frames: unavailableFrames,
      name: 'edit_timeline',
      input: { ops: [{ op: 'remove_clip', clipId }] },
      request: signal,
    })) as Record<string, unknown>;
    expect((blocked.card as { status: string }).status).toBe('blocked_by_lock');
    expect(blocked.changedRangesSec).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

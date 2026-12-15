import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EditProposalSchema, type ChatItem, type WorkbenchSnapshot } from '@linetest/contracts';
import { expect, it, vi } from 'vitest';
import { fixture } from '../../../../renderer/shared/testing/fixture.js';
import { workInterruptionReasons } from '../cards/work-interruption.js';
import { WorkEditor } from '../editor/work-editor.js';
import { fakeAnalysisBinary } from '../../../__tests__/fixtures/asset-analysis-fixtures.js';
import {
  acceptCardRequest,
  currentWork,
  tone,
  withMediaWork,
} from '../../../__tests__/fixtures/media-fixtures.js';
import type { WorkbenchHostController } from '../../../workbench/workbench-controller.js';

type Options = NonNullable<ConstructorParameters<typeof WorkbenchHostController>[0]>;

it('逐行列出进行中和排队的导出、导演、待回应的卡片和录屏，忽略已结束和非导出任务', () => {
  const snapshot = fixture('base');
  const job = { kind: 'export', title: '导出' } as const;
  const jobs: WorkbenchSnapshot['jobs'] = [
    { ...job, id: '1', state: { status: 'queued' } },
    { ...job, id: '2', state: { status: 'running', progress: 0.627 } },
    { ...job, id: '3', state: { status: 'completed' } },
    { ...job, id: '4', kind: 'ingest', state: { status: 'running', progress: 0 } },
  ];
  const target = { windowId: 1, windowTitle: '示例', autoCursor: true, autoZoom: false };
  expect(
    workInterruptionReasons({
      session: { ...snapshot.session, prompting: true },
      jobs,
      capture: { ...target, status: 'recording', startedAtMs: 0 },
    }),
  ).toEqual(['导演正在工作', '有等你确认的请求', '正在导出 63%', '导出排队中', '正在录屏']);
  expect(
    workInterruptionReasons({
      ...fixture('empty'),
      capture: { ...target, status: 'countdown', remainingSeconds: 2 },
    }),
  ).toEqual(['即将开始录屏']);
});

it('权限、澄清和用户请求各自可触发提示，已回答的卡片和待审修改卡不提示', () => {
  const snapshot = fixture('base');
  const items = snapshot.session.messages.flatMap((message) => message.items);
  const check = (item: (typeof items)[number]) =>
    workInterruptionReasons({
      ...snapshot,
      session: { ...snapshot.session, messages: [{ id: 'test', role: 'agent', items: [item] }] },
    });
  const request = {
    kind: 'user_request',
    requestId: 'record',
    reason: '录音',
    request: { type: 'record_voice' },
    status: 'pending',
  } satisfies ChatItem;
  for (const item of [...items, request]) {
    if (item.kind === 'permission') {
      expect(check(item)).toEqual(['有等你确认的请求']);
      expect(check({ ...item, response: { status: 'cancelled' } })).toEqual([]);
    } else if (item.kind === 'clarification' || item.kind === 'user_request') {
      expect(check(item)).toEqual(['有等你确认的请求']);
      expect(
        check(
          item.kind === 'clarification'
            ? { ...item, status: 'answered' }
            : { ...item, status: 'done' },
        ),
      ).toEqual([]);
    } else expect(check(item)).toEqual([]);
  }
});

function stayByDefault() {
  return vi.fn<NonNullable<Options['confirmInterruptWork']>>().mockResolvedValue('stay');
}

function exporting() {
  const confirmInterruptWork = stayByDefault();
  const exportWork = vi.fn<NonNullable<Options['exportWork']>>(
    async (_work, _dir, _preset, { signal, progress }) => {
      progress?.(0.63);
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      );
      throw signal.reason;
    },
  );
  return { confirmInterruptWork, exportWork, maxBackgroundWorks: 0 };
}

it('导出中重选同一目录不提示，留下不取消导出、不创建所选目录，确认才回首页', async () => {
  const options = exporting();
  const chooseDirectory = vi.fn<NonNullable<Options['chooseDirectory']>>();
  await withMediaWork(
    async (host, directory, root) => {
      await host.dispatch({ type: 'start_export' });
      const signal = options.exportWork.mock.calls[0]?.[3].signal;
      const before = host.getSnapshot();
      chooseDirectory.mockResolvedValueOnce(directory).mockResolvedValueOnce(join(root, 'other'));
      await host.dispatch({ type: 'open_work' });
      expect(options.confirmInterruptWork).not.toHaveBeenCalled();
      await host.dispatch({ type: 'create_work', title: '另一部作品' });
      expect(options.confirmInterruptWork).toHaveBeenCalledExactlyOnceWith({
        title: currentWork(host).metadata.title,
        reasons: ['正在导出 63%'],
      });
      expect(existsSync(join(root, 'other'))).toBe(false);
      await host.dispatch({ type: 'close_work' });
      expect(host.getSnapshot()).toEqual(before);
      expect(signal?.aborted).toBe(false);
      options.confirmInterruptWork.mockResolvedValueOnce('interrupt');
      await host.dispatch({ type: 'close_work' });
      expect(signal?.aborted).toBe(true);
      expect(host.getSnapshot().view.status).toBe('empty');
    },
    { ...options, chooseDirectory },
  );
});

it('确认期间导出进度照常广播、普通请求可执行，重开同一路径后丢弃旧确认', async () => {
  const options = exporting();
  let confirm = () => {};
  options.confirmInterruptWork.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        confirm = () => resolve('interrupt');
      }),
  );
  await withMediaWork(async (host, directory, root) => {
    await host.dispatch({ type: 'start_export' });
    const next = join(root, 'late');
    const pending = host.dispatch({ type: 'create_work', title: '迟到的切换', directory: next });
    await vi.waitFor(() => expect(options.confirmInterruptWork).toHaveBeenCalledOnce());
    const changed = vi.fn<(snapshot: WorkbenchSnapshot) => void>();
    host.subscribe(changed);
    const call = options.exportWork.mock.calls[0];
    if (!call) throw Error('缺少导出任务');
    call[3].progress?.(0.8);
    expect(changed.mock.lastCall?.[0].jobs[0]?.state).toEqual({ status: 'running', progress: 0.8 });
    const job = host.getSnapshot().jobs[0];
    if (!job) throw Error('缺少导出记录');
    await host.dispatch({ type: 'cancel_job', jobId: job.id });
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    confirm();
    await pending;
    expect(existsSync(next)).toBe(false);
    expect(host.getSnapshot().view).toMatchObject({ workDirectory: directory });
    expect(options.confirmInterruptWork).toHaveBeenCalledOnce();
  }, options);
});

it('课节间切换、关闭课程和新建课程共用确认，留下保留课节、定位和最近列表', async () => {
  const options = exporting();
  await withMediaWork(async (host, _directory, root) => {
    await host.dispatch({ type: 'create_course', title: '课程', directory: join(root, 'course') });
    for (const title of ['第一课', '第二课'])
      await host.dispatch({ type: 'create_course_episode', title });
    const [first, second] = host.getSnapshot().course?.episodes ?? [];
    if (!first || !second) throw Error('缺少课节');
    const open = { type: 'open_course_episode', episodeId: first.episodeId };
    await host.dispatch(open);
    await host.dispatch({ type: 'start_export' });
    await host.dispatch({ ...open, seekToTick: 123 });
    expect(options.confirmInterruptWork).not.toHaveBeenCalled();
    const before = host.getSnapshot();
    expect(before.pendingSeekTick).toBe(123);
    const next = join(root, 'other');
    await host.dispatch({ ...open, episodeId: second.episodeId });
    await host.dispatch({ type: 'close_course' });
    await host.dispatch({ type: 'create_course', title: '新课程', directory: next });
    expect(options.confirmInterruptWork).toHaveBeenCalledTimes(3);
    expect(host.getSnapshot()).toEqual(before);
    expect(existsSync(next)).toBe(false);
    options.confirmInterruptWork.mockResolvedValueOnce('interrupt');
    await host.dispatch({ ...open, episodeId: second.episodeId });
    expect(host.getSnapshot().course?.activeEpisodeId).toBe(second.episodeId);
    expect(options.exportWork.mock.calls[0]?.[3].signal.aborted).toBe(true);
  }, options);
});

it('只有待审修改卡时直接切换，重开原作品仍可接受', async () => {
  const confirmInterruptWork = stayByDefault();
  let editor: WorkEditor | undefined;
  await withMediaWork(
    async (host, directory, root) => {
      if (!editor) throw Error('缺少作品编辑器');
      const card = editor.propose(
        EditProposalSchema.parse({
          summary: '改为竖屏',
          commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
        }),
      );
      await host.dispatch({ type: 'create_work', directory: join(root, 'other'), title: '其他' });
      await host.dispatch({ type: 'open_work', directory });
      expect(confirmInterruptWork).not.toHaveBeenCalled();
      await host.dispatch(acceptCardRequest(host, card.cardId));
      expect(currentWork(host).aspectRatio).toBe('9:16');
    },
    { confirmInterruptWork, createWorkEditor: (...args) => (editor = new WorkEditor(...args)) },
  );
});

it.skipIf(process.platform === 'win32')(
  '离开作品不提示后台分析，重开自动重新调度未完成的素材',
  async () => {
    const confirmInterruptWork = stayByDefault();
    await withMediaWork(
      async (host, directory, root) => {
        const original = fakeAnalysisBinary(root, 'hold');
        await host.dispatch({ type: 'set_ffmpeg_path', path: original.command });
        const path = join(root, 'voice.wav');
        writeFileSync(path, tone());
        await host.dispatch({ type: 'import_asset', filePath: path });
        await original.pid();
        await host.dispatch({ type: 'close_work' });
        expect(confirmInterruptWork).not.toHaveBeenCalled();
        const restarted = fakeAnalysisBinary(root, 'unsupported');
        await host.dispatch({ type: 'set_ffmpeg_path', path: restarted.command });
        await host.dispatch({ type: 'open_work', directory });
        await restarted.pid();
        expect(confirmInterruptWork).not.toHaveBeenCalled();
      },
      { confirmInterruptWork },
    );
  },
);

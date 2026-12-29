import { expect, it, vi } from 'vitest';
import { withMediaWork } from '../../__tests__/fixtures/media-fixtures.js';
import { builtInDirectorSkills } from '../session/skills-loader.js';
import { TestWorker, secret, provider, setup } from './director-worker-fixture.js';

function fixture() {
  const workers: TestWorker[] = [];
  const options: NonNullable<Parameters<typeof withMediaWork>[1]> = {
    createBuiltinWorker(state) {
      const worker = new TestWorker(state);
      workers.push(worker);
      return worker;
    },
  };
  async function at(i: number, turnIndex = 0) {
    await vi.waitFor(() => expect(workers[i]?.requests.length).toBeGreaterThan(turnIndex));
    const worker = workers[i];
    const turn = worker?.requests[turnIndex];
    if (!worker || !turn) throw Error('缺少智能体请求');
    return { worker, turn };
  }
  async function receipt(worker: TestWorker, callId: string) {
    await vi.waitFor(() => expect(worker.receipts.some((r) => r.callId === callId)).toBe(true));
    const found = worker.receipts.find((r) => r.callId === callId);
    if (!found) throw Error('缺少工具回执：' + callId);
    const text = found.content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n');
    return { ...found, text };
  }
  return { workers, options, at, receipt };
}

it('主导演调用 orchestrator_capabilities + delegate_task(wait)，子智能体自带只读工具并直接交回结果', async () => {
  const { workers, options, at, receipt } = fixture();
  await withMediaWork(async (host, directory) => {
    await setup(host);
    await host.dispatch({
      type: 'save_builtin_provider',
      provider: { ...provider, id: 'deepseek', name: 'DeepSeek' },
    });
    const main = host.dispatch({ type: 'send_prompt', text: '让 DeepSeek 评价一下当前作品' });
    const director = await at(0);

    // 1. 查询可用编排能力，不含密钥且列出只读工具
    director.worker.emit({
      type: 'tool_call',
      turnId: director.turn.turnId,
      callId: 'cap-1',
      name: 'orchestrator_capabilities',
      args: { search: 'deepseek' },
    });
    const cap = await receipt(director.worker, 'cap-1');
    expect(cap.isError).toBe(false);
    expect(cap.text).toContain('builtin:deepseek/text');
    expect(cap.text).toContain('inspect_work');
    expect(cap.text).not.toContain(secret);
    expect(JSON.parse(cap.text).latestReview).toBeUndefined();

    // 2. 主导演发起同步等待委派
    director.worker.emit({
      type: 'tool_call',
      turnId: director.turn.turnId,
      callId: 'del-1',
      name: 'delegate_task',
      args: {
        target: 'builtin:deepseek/text',
        title: '评价当前作品',
        role: 'review',
        mode: 'wait',
        task: '请检查当前作品的时间轴与片长，给出具体评价。',
      },
    });
    const child = await at(1);
    expect(child.turn.systemPrompt).toContain('film-review');
    expect(child.turn.systemPrompt).toContain('仅作结构审阅');
    const childToolNames = child.turn.tools.map((t) => t.name);
    expect(childToolNames).toEqual([
      'inspect_work',
      'inspect_media',
      'preview_canvas',
      'web_search',
      'web_fetch',
    ]);
    for (const forbidden of [
      'write_scene',
      'edit_timeline',
      'speak_narration',
      'export_work',
      'ask_user',
      'delegate_task',
    ]) {
      expect(childToolNames).not.toContain(forbidden);
    }

    // 子智能体调用只读 inspect_work 检查真实作品
    child.worker.emit({
      type: 'tool_call',
      turnId: child.turn.turnId,
      callId: 'child-inspect',
      name: 'inspect_work',
      args: {},
    });
    const inspectRes = await receipt(child.worker, 'child-inspect');
    expect(inspectRes.isError).toBe(false);

    // 子智能体尝试越权写入或修改场记被只读边界拦截
    child.worker.emit({
      type: 'tool_call',
      turnId: child.turn.turnId,
      callId: 'child-mut',
      name: 'inspect_media',
      args: { assetId: 'a1', visualNote: '越权写入' },
    });
    const mutRes = await receipt(child.worker, 'child-mut');
    expect(mutRes.isError).toBe(true);
    expect(mutRes.text).toContain('只读');

    child.worker.emit({
      type: 'stream_event',
      event: 'thinking',
      turnId: child.turn.turnId,
      delta: '先看片长和镜头节奏',
    });
    child.worker.emit({
      type: 'stream_event',
      event: 'text',
      turnId: child.turn.turnId,
      delta: '整体节奏紧凑，建议加强开场 ' + secret,
    });
    child.worker.finish(child.turn);

    // 主导演在同轮工具回执里直接收到脱敏结论，不触发重复异步唤醒
    const delegated = await receipt(director.worker, 'del-1');
    expect(delegated.isError).toBe(false);
    const parsed = JSON.parse(delegated.text) as { status: string; summary: string };
    expect(parsed.status).toBe('completed');
    expect(parsed.summary).toBe(
      '【未收到成片画面，仅作结构审阅】\n整体节奏紧凑，建议加强开场 [已隐藏]',
    );

    director.worker.finish(director.turn);
    await main;
    // wait 模式已当场送达，不再额外唤醒主导演
    await new Promise((r) => setTimeout(r, 120));
    expect(director.worker.requests).toHaveLength(1);
    expect(workers).toHaveLength(2);
    const tasks = host.getSnapshot().session.assistantTasks;
    expect(tasks).toMatchObject([
      {
        title: '评价当前作品',
        origin: 'delegated',
        status: 'completed',
        result: parsed.summary,
      },
    ]);
    expect(tasks?.[0]?.items?.some((item) => item.kind === 'tool_call')).toBe(true);
    expect(tasks?.[0]?.items?.some((item) => item.kind === 'thought')).toBe(true);

    // 重新打开时外接通道可能没有原工具回执，主导演必须能自己取回上轮审片编号。
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    const next = host.dispatch({ type: 'send_prompt', text: '续接上次审片' });
    const resumed = await at(2);
    resumed.worker.emit({
      type: 'tool_call',
      turnId: resumed.turn.turnId,
      callId: 'resume',
      name: 'orchestrator_capabilities',
      args: {},
    });
    const restored = await receipt(resumed.worker, 'resume');
    resumed.worker.finish(resumed.turn);
    await next;
    expect(JSON.parse(restored.text).latestReview).toMatchObject({
      taskId: tasks?.[0]?.id,
      target: 'builtin:deepseek/text',
    });
    expect(restored.text).not.toContain('整体节奏紧凑');
  }, options);
});

it('异步并行委派多个子智能体，完成后自动合并结果唤醒主导演且不污染用户气泡或标题', async () => {
  const { options, at, receipt } = fixture();
  await withMediaWork(async (host) => {
    await setup(host);
    await host.dispatch({
      type: 'save_builtin_provider',
      provider: { ...provider, id: 'ds', name: 'DeepSeek' },
    });
    const main = host.dispatch({ type: 'send_prompt', text: '同时让两位评审各自提意见' });
    const director = await at(0);

    director.worker.emit({
      type: 'tool_call',
      turnId: director.turn.turnId,
      callId: 'async-1',
      name: 'delegate_task',
      args: { target: 'builtin:one/text', title: '节奏评审', mode: 'async', task: '评价节奏' },
    });
    director.worker.emit({
      type: 'tool_call',
      turnId: director.turn.turnId,
      callId: 'async-2',
      name: 'delegate_task',
      args: { target: 'builtin:ds/text', title: '文案评审', mode: 'async', task: '评价文案' },
    });
    const r1 = await receipt(director.worker, 'async-1');
    const r2 = await receipt(director.worker, 'async-2');
    expect(JSON.parse(r1.text)).toMatchObject({ status: 'running', summary: null });
    expect(JSON.parse(r2.text)).toMatchObject({ status: 'running', summary: null });

    // 主导演先结束本轮
    director.worker.finish(director.turn);
    await main;

    // 两个并行子智能体先后完成
    const c1 = await at(1);
    const c2 = await at(2);
    c1.worker.emit({
      type: 'stream_event',
      event: 'text',
      turnId: c1.turn.turnId,
      delta: '节奏偏慢',
    });
    c2.worker.emit({
      type: 'stream_event',
      event: 'text',
      turnId: c2.turn.turnId,
      delta: '金句到位',
    });
    c1.worker.finish(c1.turn);
    c2.worker.finish(c2.turn);

    // 宿主自动唤醒主导演跑第 2 轮，带上两位子智能体的结论
    const wakeTurn = await at(0, 1);
    expect(wakeTurn.turn.userMessage.text).toContain('节奏偏慢');
    expect(wakeTurn.turn.userMessage.text).toContain('金句到位');
    wakeTurn.worker.emit({
      type: 'stream_event',
      event: 'text',
      turnId: wakeTurn.turn.turnId,
      delta: '综合两位评审意见：保留金句并加快前 10 秒节奏。',
    });
    wakeTurn.worker.finish(wakeTurn.turn);

    await vi.waitFor(() => expect(host.getSnapshot().session.prompting).toBe(false));
    const snap = host.getSnapshot().session;
    const wakeMsg = snap.messages.find((m) => m.subagentWake);
    expect(wakeMsg?.subagentWake?.taskIds).toHaveLength(2);
    expect(snap.conversations[0]?.title).toContain('同时让两位评审');
  }, options);
});

it('task_cancel 立即中止子智能体并取消自动唤醒，界面追问沿用只读工具且不打扰主导演', async () => {
  const { options, at, receipt } = fixture();
  await withMediaWork(async (host, directory) => {
    const work = await setup(host);
    const main = host.dispatch({ type: 'send_prompt', text: '派发一个子任务' });
    const director = await at(0);

    director.worker.emit({
      type: 'tool_call',
      turnId: director.turn.turnId,
      callId: 'spawn',
      name: 'delegate_task',
      args: { target: 'builtin:one/text', title: '可取消任务', mode: 'async', task: '检查字幕' },
    });
    const spawned = JSON.parse((await receipt(director.worker, 'spawn')).text) as {
      taskId: string;
    };
    await at(1);

    director.worker.emit({
      type: 'tool_call',
      turnId: director.turn.turnId,
      callId: 'cancel',
      name: 'task_cancel',
      args: { taskId: spawned.taskId },
    });
    const cancelled = JSON.parse((await receipt(director.worker, 'cancel')).text) as {
      status: string;
    };
    expect(cancelled.status).toBe('cancel_requested');

    // 重新委派一个已完成任务，供用户侧栏手动追问
    director.worker.emit({
      type: 'tool_call',
      turnId: director.turn.turnId,
      callId: 'spawn-2',
      name: 'delegate_task',
      args: { target: 'builtin:one/text', title: '字幕审校', mode: 'wait', task: '看字幕' },
    });
    const child2 = await at(2);
    child2.worker.emit({
      type: 'stream_event',
      event: 'text',
      turnId: child2.turn.turnId,
      delta: '第 3 秒有错别字',
    });
    child2.worker.finish(child2.turn);
    const done2 = JSON.parse((await receipt(director.worker, 'spawn-2')).text) as {
      taskId: string;
    };

    director.worker.finish(director.turn);
    await main;
    await new Promise((r) => setTimeout(r, 120));
    expect(director.worker.requests).toHaveLength(1);

    // 关闭重开后恢复历史，用户在侧栏追问子智能体
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    const convId = host.getSnapshot().session.activeConversationId;
    if (!convId) throw Error('缺少对话');
    // 关闭联网查资料后，界面追问仅暴露只读作品工具，不含联网与写入工具
    await host.dispatch({ type: 'save_web_research_config', config: { enabled: false } });
    const followUp = host.dispatch({
      type: 'continue_assistant',
      workId: work.workId,
      conversationId: convId,
      previousId: done2.taskId,
      task: '具体是哪个字？',
    });
    const child3 = await at(3);
    expect(child3.turn.tools.map((t) => t.name)).toEqual([
      'inspect_work',
      'inspect_media',
      'preview_canvas',
    ]);
    expect(child3.turn.userMessage.text).toContain('第 3 秒有错别字');
    expect(child3.turn.userMessage.text).toContain('具体是哪个字？');
    child3.worker.emit({
      type: 'stream_event',
      event: 'text',
      turnId: child3.turn.turnId,
      delta: '把「的」改成「得」。',
    });
    child3.worker.finish(child3.turn);
    await followUp;

    const latest = host.getSnapshot().session.assistantTasks?.at(-1);
    expect(latest).toMatchObject({
      origin: 'user',
      status: 'completed',
      result: '把「的」改成「得」。',
    });
  }, options);
});

it('wait 模式等待超时后返回 waitTimedOut，并无缝升级为完成后自动唤醒主导演', async () => {
  const { options, at, receipt } = fixture();
  await withMediaWork(async (host) => {
    await setup(host);
    const main = host.dispatch({ type: 'send_prompt', text: '慢速评审测试' });
    const director = await at(0);

    director.worker.emit({
      type: 'tool_call',
      turnId: director.turn.turnId,
      callId: 'wait-slow',
      name: 'delegate_task',
      args: {
        target: 'builtin:one/text',
        title: '深度审片',
        mode: 'wait',
        timeoutMs: 1000,
        task: '详细评估整片结构',
      },
    });
    const child = await at(1);
    const timedOut = JSON.parse((await receipt(director.worker, 'wait-slow')).text) as {
      status: string;
      waitTimedOut?: boolean;
      next?: string;
    };
    expect(timedOut.status).toBe('running');
    expect(timedOut.waitTimedOut).toBe(true);
    expect(timedOut.next).toContain('自动唤醒');
    // 唤醒消息要到下一轮才能处理。实测外接导演会用 sleep 占住当前轮，拖延已完成的审片。
    expect(timedOut.next).toContain('不要调用 sleep');

    // 主导演先结束首轮，子智能体稍后完成并自动唤醒主导演第 2 轮
    director.worker.finish(director.turn);
    await main;
    child.worker.emit({
      type: 'stream_event',
      event: 'text',
      turnId: child.turn.turnId,
      delta: '中段过渡偏急，建议留 1.5 秒呼吸感',
    });
    child.worker.finish(child.turn);

    const wakeTurn = await at(0, 1);
    expect(wakeTurn.turn.userMessage.text).toContain('中段过渡偏急');
    wakeTurn.worker.emit({
      type: 'stream_event',
      event: 'text',
      turnId: wakeTurn.turn.turnId,
      delta: '收到深度审片意见，已整理建议给你。',
    });
    wakeTurn.worker.finish(wakeTurn.turn);
    await vi.waitFor(() => expect(host.getSnapshot().session.prompting).toBe(false));
  }, options);
});

function expectRecheckResult(check: string, result: string) {
  if (check === '撤回') expect(result).toContain('版本已变化或失效');
  if (check === '完整') expect(result).toBe('动作已修复');
  if (check === '普通' || check === '无图') expect(result).toContain('仅作结构审阅');
  if (check === '漏看' || check === '无图') expect(result).toContain('复查证据不足');
}

function expectReviewMessage(
  turn: TestWorker['requests'][number],
  check: string,
  visual: boolean,
  cardId: string,
) {
  const scoped = check !== '普通';
  const skills = builtInDirectorSkills();
  const reviewSkill = skills.readFilmReview(false);
  const short = skills.readFilmReview(true);
  expect(short.length).toBeLessThan(reviewSkill.length / 2);
  expect(turn.systemPrompt).toContain(scoped ? short : reviewSkill);
  expect(turn.systemPrompt.includes('初审从观众看到的内容开始')).toBe(!scoped);
  const attached = visual && scoped && check !== '漏看';
  expect(turn.userMessage.images?.map((i) => i.data) ?? []).toEqual(
    attached ? ['Yw==', 'ZA=='] : [],
  );

  if (check !== '普通') {
    const text = turn.userMessage.text;
    expect(text).toContain('【增量复查】');
    expect(text.includes(cardId)).toBe(visual);
    expect(text).not.toMatch(/YQ==|Yg==|Yw==|ZA==/u);
    if (attached) {
      expect(text).toContain('对应区间（秒）[[0.2,0.7]]');
      expect(text).toContain('frameIndices');
    }
  }
}

const motionTrace = {
  stepPx: 3,
  tracks: [{ atPct: [40, 50] as [number, number], dxPx: [-6, 0, 6], dyPx: [0, 0, 0] }],
};

const reviewCases = [
  ['auto', '普通'],
  ['approval_required', '普通'],
  ['auto', '无图'],
  ['approval_required', '漏看'],
  ['approval_required', '完整'],
  ['approval_required', '撤回'],
] as const;

it.each(reviewCases)(
  '%s 只读审片分清已接受和待审画面，%s复查只以本次收到的图片核实覆盖范围',
  async (mode, check) => {
    const visual = mode === 'approval_required';
    const expectedPreviews = visual && check !== '普通' ? 2 : 1;
    let previews = 0;
    const { options, at, receipt } = fixture();
    await withMediaWork(
      async (host) => {
        await setup(host);
        if (visual)
          await host.dispatch({
            type: 'save_builtin_provider',
            provider: {
              ...provider,
              id: 'vision',
              name: '看图',
              customModels: [
                {
                  ...provider.customModels[0],
                  id: 'image',
                  supportsImages: true,
                  reasoning: false,
                  contextWindow: 32000,
                },
              ],
            },
          });
        await host.dispatch({ type: 'set_agent_permission_mode', mode });
        const main = host.dispatch({ type: 'send_prompt', text: '直接做并审片' });
        const director = await at(0);
        director.worker.emit({
          type: 'tool_call',
          turnId: director.turn.turnId,
          callId: 'write',
          name: 'write_scene',
          args: {
            runtime: 'svg',
            durationSec: 1,
            code: 'export function renderFrame(){return "<svg></svg>"}',
          },
        });
        const written = await receipt(director.worker, 'write');
        expect(written.isError, written.text).toBe(false);
        const card = host
          .getSnapshot()
          .session.messages.flatMap((m) => m.items)
          .find((i) => i.kind === 'modification')?.card;
        if (!card) throw new Error('缺少画面卡');
        expect(card.status).toBe(visual ? 'pending' : 'accepted');
        director.worker.emit({
          type: 'tool_call',
          turnId: director.turn.turnId,
          callId: 'review',
          name: 'delegate_task',
          args: {
            task: '复核画面',
            role: 'review',
            mode: 'wait',
            target: visual ? 'builtin:vision/image' : 'builtin:one/text',
          },
        });
        const child = await at(1);
        // 逐人跟踪和复查都依赖完整正文，只有技能名或某个标题不能证明审片员收到了检查方法。
        const reviewSkill = builtInDirectorSkills().readSkill('film-review');
        expect(child.turn.systemPrompt).toContain(reviewSkill);
        child.worker.emit({
          type: 'tool_call',
          turnId: child.turn.turnId,
          callId: 'frame',
          name: 'preview_canvas',
          args: {
            cardId: card.cardId,
            batch: [
              { atSec: [0, 0.1, 0.2], region: [0.5, 0, 0.5, 1] },
              { atSec: [0], region: [0, 0, 0.5, 1] },
            ],
          },
        });
        const frame = await receipt(child.worker, 'frame');
        expect(frame.isError, frame.text).toBe(false);
        expect(frame.content.filter((x) => x.type === 'image').map((x) => x.data)).toEqual(
          visual ? ['YQ==', 'Yg=='] : [],
        );
        expect(frame.text).not.toMatch(/YQ==|Yg==/u);
        expect(JSON.parse(frame.text).sheets).toEqual([
          {
            frameIndices: [0, 3, 6],
            timesSec: [0, 0.1, 0.2],
            region: [0.5, 0, 0.5, 1],
            ...(visual && { motionTrace }),
          },
          { frameIndices: [0], timesSec: [0], region: [0, 0, 0.5, 1] },
        ]);
        if (visual) expect(frame.text).toContain(card.cardId);
        else {
          expect(frame.text).toContain('当前模型看不了图片');
          expect(frame.text).not.toContain(card.cardId);
        }
        child.worker.emit({
          type: 'stream_event',
          event: 'text',
          turnId: child.turn.turnId,
          delta: visual ? '已看片段' : '看不到画面',
        });
        child.worker.finish(child.turn);
        const review = JSON.parse((await receipt(director.worker, 'review')).text) as {
          taskId: string;
          summary: string;
        };
        expect(review.summary.includes('仅作结构审阅')).toBe(!visual);
        director.worker.emit({
          type: 'tool_call',
          turnId: director.turn.turnId,
          callId: 'recheck',
          name: 'delegate_task',
          args: {
            continueTaskId: review.taskId,
            mode: 'wait',
            task: '复查同一时间点',
            ...(check !== '普通' && { recheck: { cardId: card.cardId, rangesSec: [[0.2, 0.7]] } }),
          },
        });
        const recheck = await at(2);
        expectReviewMessage(recheck.turn, check, visual, card.cardId);
        expect(previews).toBe(expectedPreviews);
        expect(recheck.turn.userMessage.text).toContain(JSON.stringify(review.summary));
        if (check === '漏看' || check === '无图') {
          const text = recheck.turn.userMessage.text;
          const args = JSON.parse(text.split('\n').at(-1) ?? '');
          expect(args.batch[1].rangeSec).toEqual([0.2, 0.7]);
          if (check === '漏看') args.batch = [{ atSec: [0] }, { atSec: [0.9] }];
          recheck.worker.emit({
            type: 'tool_call',
            turnId: recheck.turn.turnId,
            callId: 'fresh',
            name: 'preview_canvas',
            args,
          });
          const fresh = await receipt(recheck.worker, 'fresh');
          expect(fresh.isError, fresh.text).toBe(false);
          expect(fresh.content.filter((item) => item.type === 'image')).toHaveLength(
            visual ? 2 : 0,
          );
        }
        if (check === '撤回')
          await host.dispatch({ type: 'review_card', action: 'reject', cardId: card.cardId });
        recheck.worker.emit({
          type: 'stream_event',
          event: 'text',
          turnId: recheck.turn.turnId,
          delta: check === '普通' ? '未重新抽帧' : '动作已修复',
        });
        recheck.worker.finish(recheck.turn);
        const response = await receipt(director.worker, 'recheck');
        // 自动接受提示是回执之后的独立文本块。
        const result = JSON.parse(response.text.split('\n')[0] ?? '').summary;
        expectRecheckResult(check, result);
        director.worker.finish(director.turn);
        await main;
      },
      {
        ...options,
        frames: {
          async inspect(_work, input) {
            previews++;
            if (check === '漏看' && previews === 2) throw new Error('首批画面不可用');
            if (input.frameIndices.length === 4 && input.frameIndices[3] === 0)
              expect(input.sheets?.[0]?.region).toEqual([0.5, 0, 0.5, 1]);
            expect(input.cardId !== undefined).toBe(visual);
            return {
              frames: input.frameIndices.map((frameIndex) => ({ frameIndex, issues: [] })),
              sheets: (input.sheets ?? []).map((g, i) => ({
                ...g,
                ...(g.frameCount === 3 && g.region && { motionTrace }),
                image: {
                  mimeType: 'image/jpeg',
                  data: previews === 1 ? (i ? 'Yg==' : 'YQ==') : i ? 'ZA==' : 'Yw==',
                },
              })),
            };
          },
        },
      },
    );
  },
);

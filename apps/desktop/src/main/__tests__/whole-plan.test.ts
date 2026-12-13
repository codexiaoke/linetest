import { expect, it, vi } from 'vitest';
import {
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { formatShortCardId, VideoToolSchemas, type ModificationCard } from '@linetest/contracts';
import { compactModificationCard } from '../../acp-bridge/compact-tools.js';
import type { WorkbenchHostController } from '../workbench-controller.js';
import { resolveTurnReferences } from '../prompt-references.js';
import { publishedName } from '../scene-files.js';
import {
  reviewVersion,
  callDirector,
  currentWork,
  tone,
  voiceClip,
  withMediaWork,
  withTemplateWork,
} from './media-fixtures.js';

const add = { type: 'add_clip', trackId: 'voice', clip: voiceClip('line', '原稿') };
const change = { type: 'edit_take', clipId: 'line', takeId: 'a', text: '新稿' };
const independent = { type: 'set_aspect_ratio', aspectRatio: '9:16' };
const music = {
  kind: 'audio_package',
  plan: '初稿',
  summary: '加入底乐',
  bgm: { presetId: 'coastal_breeze', loopToEnd: true },
};
function harness(host: WorkbenchHostController) {
  const edit = async (
    command: unknown,
    options: { plan?: string | undefined; supersedesCardId?: string } = { plan: '初稿' },
  ) =>
    VideoToolSchemas.propose_timeline_edit.output.parse(
      await callDirector(host, 'propose_timeline_edit', {
        summary: '修订',
        commands: [command],
        ...options,
      }),
    ).card;
  const review = (
    card: ModificationCard,
    action: 'accept' | 'reject' | 'preview' | 'undo' = 'accept',
  ) =>
    host.dispatch({
      type: 'review_card',
      cardId: card.cardId,
      action,
      reviewVersion: reviewVersion(host, card.cardId),
    });
  const current = (card: ModificationCard) => {
    for (const m of host.getSnapshot().session.messages)
      for (const i of m.items)
        if (i.kind === 'modification' && i.card.cardId === card.cardId) return i.card;
    throw Error('缺少卡');
  };
  const whole = (
    cards: ModificationCard[],
    action: 'accept' | 'preview' | 'end_preview' = 'accept',
  ) => {
    const planId = cards[0]?.plan?.id;
    if (!planId) throw Error('缺少方案');
    return host.dispatch({
      type: 'review_plan',
      reviewVersion: reviewVersion(host, cards[0]?.cardId),
      action,
      planId,
      cardIds: cards.map((c) => c.cardId),
    });
  };
  const bgm = async () =>
    VideoToolSchemas.propose_auto_edit.output.parse(
      await callDirector(host, 'propose_auto_edit', music),
    ).card;
  return { edit, review, current, whole, bgm };
}

it('方案前缀决定制卡、锁与改字基线，散卡隔离。整片只写一次，保留逐张撤销', async () => {
  await withMediaWork(async (host) => {
    const { edit, review, current, whole, bgm } = harness(host);
    const initial = currentWork(host);
    const a = await edit(add);
    const b = await edit(change);
    await expect(edit(change, {})).rejects.toThrow();
    const c = await bgm();
    expect(b.commandContext?.[0]?.baseText).toBe('原稿');
    expect(b.plan).toEqual({ id: a.plan?.id, title: '初稿', index: 2, dependsOn: [a.cardId] });
    expect(c.plan?.dependsOn).toEqual([]);
    expect(compactModificationCard(b).plan?.dependsOn).toEqual([formatShortCardId(a.cardId)]);
    await expect(review(b)).rejects.toThrow('需先接受 ' + formatShortCardId(a.cardId));
    await expect(whole([a, b])).rejects.toThrow('已变化');
    expect(currentWork(host)).toEqual(initial);
    await review(b, 'preview');
    const single = host.getSnapshot().view;
    expect(single.status !== 'empty' && single.timeline.clips).toHaveLength(1);
    await whole([a, b, c], 'preview');
    const preview = host.getSnapshot().view;
    expect(preview.status !== 'empty' && preview.timeline.clips).toHaveLength(2);
    await whole([a, b, c], 'end_preview');
    expect(currentWork(host)).toEqual(initial);
    const repo = host['current']?.editor.repo;
    if (!repo) throw Error('作品未打开');
    const save = vi.spyOn(repo, 'save');
    await whole([a, b, c]);
    expect(save).toHaveBeenCalledTimes(1);
    expect([a, b, c].map((card) => current(card).status)).toEqual([
      'accepted',
      'accepted',
      'accepted',
    ]);
    expect(host.getSnapshot().undoCount).toBe(3);
    expect(currentWork(host).tracks.find((t) => t.kind === 'audio')?.clips[0]?.range.endTick).toBe(
      add.clip.range.endTick,
    );
    await expect(review(a, 'undo')).rejects.toThrow(formatShortCardId(b.cardId));
    for (const card of [b, c, a]) await review(card, 'undo');
    expect(currentWork(host)).toEqual(initial);
    expect((await edit(add)).plan?.id).not.toBe(a.plan?.id);
  });
});

it.each(['拒绝', '撤回'])('%s后依赖链回收，非依赖卡保留，导演在大纲能查到原因', async (action) => {
  await withMediaWork(async (host) => {
    const { edit, review, current, bgm } = harness(host);
    const a = await edit(add);
    const b = await edit(change);
    const c = await edit({ ...change, text: '第三稿' });
    const d = await bgm();
    await review(c, 'preview');
    if (action === '拒绝') await review(a, 'reject');
    else await callDirector(host, 'withdraw_change_card', { cardId: a.cardId, reason: '重做' });
    expect(host.getSnapshot().view.status).toBe('base');
    const reason = '依赖的 ' + formatShortCardId(a.cardId) + ' 已被' + action;
    expect(current(b)).toMatchObject({ status: 'withdrawn', withdrawnReason: reason });
    expect(current(c).status).toBe('withdrawn');
    expect(JSON.stringify(await callDirector(host, 'get_work_outline', {}))).toContain(reason);
    expect(current(d).status).toBe('pending');
    await review(d);
  });
});

it('拒绝中间的独立卡后，后续卡仍以首张未决卡为基线', async () => {
  await withMediaWork(async (host) => {
    const { edit, review, current, whole } = harness(host);
    const a = await edit(add);
    const b = await edit(independent);
    const c = await edit(change);
    await review(b, 'reject');
    expect(current(c)).toMatchObject({ status: 'pending', plan: { dependsOn: [a.cardId] } });
    await whole([a, c]);
  });
});

it('返修继承位置，换号后重算依赖，原文过期时不悄悄覆盖', async () => {
  await withMediaWork(async (host) => {
    const { edit, review, current, whole } = harness(host);
    const a = await edit(add);
    const b = await edit(change);
    const c = await edit(independent);
    const v2 = await edit(add, { supersedesCardId: a.cardId });
    expect(v2.plan).toEqual(a.plan);
    expect(current(b).plan?.dependsOn).toEqual([v2.cardId]);
    await expect(review(b)).rejects.toThrow(formatShortCardId(v2.cardId));
    const v3 = await edit(
      { ...add, clip: voiceClip('line', '其他原稿') },
      { supersedesCardId: v2.cardId },
    );
    expect(current(b)).toMatchObject({
      status: 'withdrawn',
      withdrawnReason: expect.stringContaining('文字'),
    });
    expect(current(c).status).toBe('pending');
    await whole([v3, c]);
  });
});

it('锁与散卡改字使整片预检点名失败，作品和历史不变，外部撤销后可继续', async () => {
  await withMediaWork(async (host) => {
    const { edit, review, current, whole } = harness(host);
    await review(await edit(add, {}));
    const a = await edit(independent);
    const b = await edit(change);
    await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: 'line' } });
    expect(current(b).status).toBe('blocked_by_lock');
    const before = currentWork(host);
    await expect(whole([a, b])).rejects.toThrow(new RegExp(formatShortCardId(b.cardId) + '.*定稿'));
    expect(currentWork(host)).toEqual(before);
    expect(host.getSnapshot().undoCount).toBe(2);
    await host.dispatch({ type: 'undo' });
    expect(current(b).status).toBe('pending');
    await review(await edit({ ...change, text: '外部修改' }, {}));
    expect(current(b).planError).toContain('文字');
    await expect(whole([a, b])).rejects.toThrow(formatShortCardId(b.cardId));
    await host.dispatch({ type: 'undo' });
    expect(current(b).planError).toBeUndefined();
    await whole([a, b]);
  });
});

it('写审阅日志失败回收新归档；清单已提交但索引失败时重开恢复整组', async () => {
  await withMediaWork(async (host, directory) => {
    const { edit, bgm, current, whole } = harness(host);
    const a = await edit(add);
    const b = await bgm();
    const repo = host['current']?.editor.repo;
    if (!repo) throw Error('作品未打开');
    const bytes = () => readFileSync(join(directory, 'linetest.json'));
    const original = bytes();
    vi.spyOn(repo.index, 'beginReview').mockImplementationOnce(() => {
      throw Error('磁盘写满');
    });
    await expect(whole([a, b])).rejects.toThrow('磁盘写满');
    expect(bytes()).toEqual(original);
    expect(host.getSnapshot().undoCount).toBe(0);
    expect([current(a).status, current(b).status]).toEqual(['pending', 'pending']);
    expect(
      readdirSync(join(directory, 'assets/generated')).filter((n) => !n.includes('draft')),
    ).toEqual([]);
    vi.spyOn(repo.index, 'syncWork').mockImplementationOnce(() => {
      throw Error('写索引中断');
    });
    await expect(whole([a, b])).rejects.toThrow('作品已保存，请重新打开');
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    expect(currentWork(host).tracks.flatMap((t) => t.clips)).toHaveLength(2);
    expect([current(a).status, current(b).status]).toEqual(['accepted', 'accepted']);
    expect(readdirSync(join(directory, 'assets/generated')).some((n) => n.includes('draft'))).toBe(
      false,
    );
  });
});

it('不同对话和已结方案都不复用方案号，重新打开恢复待审基线，自动接受仍逐张记录', async () => {
  await withMediaWork(async (host, directory) => {
    const { edit, current, whole } = harness(host);
    const a = await edit(add);
    const b = await edit(change);
    const conversationId = host.getSnapshot().session.activeConversationId;
    if (!conversationId) throw Error('缺少会话');
    await host.dispatch({ type: 'create_conversation' });
    const other = await edit(add);
    expect(other.plan?.id).not.toBe(a.plan?.id);
    await expect(whole([a, b])).rejects.toThrow('当前会话');
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    await host.dispatch({ type: 'select_conversation', conversationId });
    expect(current(b).plan).toEqual(b.plan);
    await whole([a, b]);
    await host.dispatch({ type: 'set_agent_permission_mode', mode: 'auto_accept_edits' });
    const auto = await edit({ ...change, text: '第三稿' });
    expect(auto.plan?.id).not.toBe(a.plan?.id);
    expect(auto.status).toBe('accepted');
    expect((await edit(independent)).status).toBe('accepted');
    expect(host.getSnapshot().undoCount).toBe(4);
  });
});

it('工具协议拒绝空标题、超长标题与同时指定两种预览目标', () => {
  const input = { commands: [independent], summary: '画幅' };
  for (const plan of ['  ', '长'.repeat(25)])
    expect(VideoToolSchemas.propose_timeline_edit.input.safeParse({ ...input, plan }).success).toBe(
      false,
    );
  for (const mode of ['video', 'storyboard', 'frames']) {
    const args = {
      mode,
      planId: 'plan',
      ...(mode === 'frames' && { frameIndices: [0], aspectRatio: '16:9' }),
    };
    expect(VideoToolSchemas.preview.input.safeParse(args).success).toBe(true);
    expect(VideoToolSchemas.preview.input.safeParse({ ...args, cardId: 'card' }).success).toBe(
      false,
    );
  }
});

it('三张卡只有相邻依赖，拒绝第一张时逐级点名。跨轨引用按写入与读取交集判定', async () => {
  await withMediaWork(async (host) => {
    const { edit, review, current } = harness(host);
    const a = await edit(add);
    const b = await edit({
      type: 'add_clip',
      trackId: 'cue',
      clip: {
        ...voiceClip('caption', '包装'),
        anchor: { targetClipId: 'line', cueId: 'word', offsetTicks: 0 },
      },
    });
    const c = await edit({
      type: 'add_clip',
      trackId: 'cue',
      clip: voiceClip('second', '后续字幕', 300000),
    });
    expect(b.plan?.dependsOn).toEqual([a.cardId]);
    expect(c.plan?.dependsOn).toEqual([b.cardId]);
    await review(a, 'reject');
    expect(current(c).withdrawnReason).toContain(formatShortCardId(b.cardId));
  });
});

it('方案作用于配音目标与词锚，接受前仅投影可读，拒绝后不再授权暂存配音', async () => {
  await withMediaWork(
    async (host) => {
      const { edit, review } = harness(host);
      const first = await edit(add);
      const result = await callDirector(host, 'propose_narration', {
        mode: 'synthesize',
        summary: '配音',
        plan: '初稿',
        clipIds: ['line'],
      });
      if (!('card' in result) || !result.card) throw Error('缺少配音卡');
      const second = result.card;
      expect(second.plan?.dependsOn).toEqual([first.cardId]);
      const editor = host['current']?.editor;
      if (!editor) throw Error('作品没有打开');
      const preview = editor.previewCard(second.cardId);
      const asset = preview.work.assets[0];
      if (!asset) throw Error('没有配音');
      expect(preview.resolvePreviewAudio(asset.id)).toContain(asset.id);
      await expect(host.readAsset(asset.id)).rejects.toThrow('素材未登记');
      await review(second, 'preview');
      expect((await host.readAsset(asset.id)).bytes.length).toBeGreaterThan(0);
      await review(first, 'reject');
      expect(() => preview.resolvePreviewAudio(asset.id)).toThrow();
      expect(currentWork(host).assets).toEqual([]);
    },
    { speechGateway: { saySynthesizer: async () => tone() } },
  );
});

it('方案先设置变量、再绑定两张包装、改值，暂存改动和第二个正式文件冲突都阻止整组落地', async () => {
  await withTemplateWork(async (host, directory) => {
    const { edit, current, whole } = harness(host);
    const price = (value: number) =>
      edit({ type: 'set_variable', variable: { id: 'price', label: '售价', value } });
    const scene = async (startTick: number) => {
      const result = await callDirector(host, 'propose_scene', {
        plan: '初稿',
        kind: 'template',
        summary: '加入价格标签',
        trackId: 'overlay',
        templateId: 'overlay_price_tag',
        startTick,
        durationTicks: 60000,
        props: { price: { $var: 'price' } },
      });
      if (!('card' in result) || !result.card || !result.card.stagingScenePaths[0])
        throw Error('缺少包装');
      const name = result.card.stagingScenePaths[0];
      return {
        card: result.card,
        source: join(directory, name),
        target: join(directory, publishedName(name)),
      };
    };
    const initial = currentWork(host);
    const first = await price(9);
    const a = await scene(0);
    const b = await scene(60000);
    const last = await price(19);
    expect(a.card.plan?.dependsOn).toEqual([first.cardId]);
    expect(last.commandContext?.[0]?.affectedClips).toHaveLength(2);
    const cards = [first, a.card, b.card, last];
    const id = formatShortCardId(b.card.cardId);
    const bytes = readFileSync(b.source);
    writeFileSync(b.source, '替换的草稿');
    await expect(whole(cards)).rejects.toThrow(id);
    expect(currentWork(host)).toEqual(initial);
    expect(existsSync(a.target)).toBe(false);
    writeFileSync(b.source, bytes);
    writeFileSync(b.target, '占用');
    await expect(whole(cards)).rejects.toThrow(new RegExp(id + '.*占用'));
    expect(currentWork(host)).toEqual(initial);
    expect(cards.map((c) => current(c).status)).toEqual(cards.map(() => 'pending'));
    expect(existsSync(a.target)).toBe(false);
    expect(readFileSync(b.target, 'utf8')).toBe('占用');
    expect(existsSync(a.source)).toBe(true);
    unlinkSync(b.target);
    await whole(cards);
    expect(currentWork(host).variables?.[0]?.value).toBe(19);
    expect([a, b].every((it) => existsSync(it.target) && !existsSync(it.source))).toBe(true);
  });
});

it('模板挂靠前卡词锚，精华版比较前卡基线，部分接受后继续按位置审阅', async () => {
  await withTemplateWork(async (host) => {
    const { edit, review, current, whole } = harness(host);
    const clip = voiceClip('line', '原稿');
    const payload = clip.takes[0]?.payload;
    if (payload?.kind !== 'narration') throw Error('缺少旁白');
    payload.words = [{ id: 'word', text: '原稿', startTick: 15000, endTick: 45000 }];
    const first = await edit({ ...add, clip });
    const result = await callDirector(host, 'propose_scene', {
      kind: 'template',
      templateId: 'overlay_news_bug',
      props: { title: '现场' },
      summary: '挂靠旁白',
      plan: '初稿',
      trackId: 'overlay',
      anchor: { targetClipId: 'line', cueId: 'word', offsetTicks: 0 },
    });
    if (!('card' in result) || !result.card) throw Error('缺少角标');
    const second = result.card;
    expect(second.plan?.dependsOn).toEqual([first.cardId]);
    await review(second, 'preview');
    const view = host.getSnapshot().view;
    expect(
      view.status === 'preview' &&
        view.timeline.clips.find((c) => c.trackId === 'overlay')?.range.startTick,
    ).toBe(45000);
    await review(first);
    expect(current(second).plan?.dependsOn).toEqual([first.cardId]);
    const cut = { id: 'short', title: '看点', segments: [{ startTick: 30000, endTick: 90000 }] };
    const a = await edit({ type: 'set_cut', cut });
    const b = await edit({ type: 'set_cut', cut: { ...cut, title: '看点回顾' } });
    expect(b.plan?.dependsOn).toEqual([a.cardId]);
    expect(b.commandContext?.[0]?.baseCut).toEqual(cut);
    await whole([second, a, b]);
    expect(currentWork(host).cuts?.[0]?.title).toBe('看点回顾');
  });
});

it('变量制卡采用前序方案投影，散卡同名创建导致整组过期，外部撤销后恢复', async () => {
  await withMediaWork(async (host) => {
    const { edit, review, current, whole } = harness(host);
    const set = (value: number) => ({
      type: 'set_variable',
      variable: { id: 'p', label: '售价', value },
    });
    const a = await edit(set(1));
    const b = await edit(set(2));
    const c = await edit({ type: 'remove_variable', variableId: 'p' });
    expect(a.commandContext?.[0]).toMatchObject({ baseVariable: null });
    expect(b.commandContext?.[0]).toMatchObject({ baseVariable: set(1).variable });
    expect(c.commandContext?.[0]).toMatchObject({ baseVariable: set(2).variable });
    await review(await edit(set(8), {}));
    expect(current(a).planError).toMatch(/变量.*重新制卡/);
    await expect(whole([a, b, c], 'preview')).rejects.toThrow(/变量.*重新制卡/);
    await expect(whole([a, b, c])).rejects.toThrow(/变量.*重新制卡/);
    expect(currentWork(host).variables).toEqual([set(8).variable]);
    await host.dispatch({ type: 'undo' });
    await whole([a, b, c]);
    expect(currentWork(host).variables).toEqual([]);
  });
});

const dict = {
  type: 'set_pronunciation_dict',
  rules: [{ id: 'rule', term: '原稿', reading: '替换文本' }],
};
const cutCommand = {
  type: 'set_cut',
  cut: { id: 'short', title: '开头', segments: [{ startTick: 0, endTick: 90000 }] },
};
const lineWithWord = {
  ...add,
  clip: {
    ...add.clip,
    takes: [
      {
        id: 'a',
        label: 'A',
        payload: {
          kind: 'narration',
          text: '原稿',
          words: [{ id: 'word', text: '原稿', startTick: 12000, endTick: 36000 }],
        },
      },
    ],
  },
};
const anchored = {
  type: 'add_clip',
  trackId: 'cue',
  clip: {
    ...voiceClip('child', '挂靠'),
    anchor: { targetClipId: 'line', cueId: 'word', offsetTicks: 0 },
  },
};
const slider = (fieldPath: string[], value: number) => ({
  id: 'time',
  label: '时间',
  commandIndex: 0,
  kind: 'slider',
  fieldPath: ['clip', ...fieldPath],
  value,
  min: 0,
  max: 300000,
  step: 1,
});
async function propose(
  host: WorkbenchHostController,
  commands: unknown[],
  tunableParams: unknown[] = [],
  plan = '初稿',
) {
  return VideoToolSchemas.propose_timeline_edit.output.parse(
    await callDirector(host, 'propose_timeline_edit', {
      summary: '调整',
      plan,
      commands,
      tunableParams,
    }),
  ).card;
}
async function dub(host: WorkbenchHostController, batch = false) {
  const result = await callDirector(host, 'propose_narration', {
    mode: 'synthesize',
    plan: '初稿',
    summary: '配音',
    clipIds: ['line'],
    ...(batch && { syncVisualTrack: false }),
  });
  if (!('card' in result) || !result.card) throw Error('缺少配音卡');
  return result.card;
}

it.each([false, true])('受锁前卡不参与外部合成，自动接受=%s', async (auto) => {
  const synth = vi.fn(async () => tone());
  await withMediaWork(
    async (host, directory) => {
      const { edit, review } = harness(host);
      await review(await edit(add, {}));
      await review(await edit({ ...add, trackId: 'cue', clip: voiceClip('locked', '已定稿') }, {}));
      await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: 'locked' } });
      if (auto)
        await host.dispatch({ type: 'set_agent_permission_mode', mode: 'auto_accept_edits' });
      const a = await propose(host, [{ ...change, clipId: 'locked' }, dict]);
      expect(a.status).toBe('blocked_by_lock');
      await expect(dub(host, auto)).rejects.toThrow(/定稿/);
      expect(synth).not.toHaveBeenCalled();
      expect(existsSync(join(directory, '.linetest/tts-cache'))).toBe(false);
      expect(currentWork(host).assets).toEqual([]);
    },
    { ttsSynthesizer: synth },
  );
});

it.each([false, true])('配音依赖实际词典，拒绝前卡后不能采用，自动接受=%s', async (auto) => {
  const synth = vi.fn<(text: string) => Promise<Buffer>>(async () => tone());
  await withMediaWork(
    async (host) => {
      const { edit, review, current } = harness(host);
      await review(await edit(add, {}));
      const a = await edit(dict);
      if (auto)
        await host.dispatch({ type: 'set_agent_permission_mode', mode: 'auto_accept_edits' });
      const b = await dub(host, auto);
      expect(synth.mock.calls[0]?.[0]).toBe('替换文本');
      expect(b).toMatchObject({ status: 'pending', plan: { dependsOn: [a.cardId] } });
      await review(a, 'reject');
      expect(current(b).status).toBe('withdrawn');
      await expect(review(b)).rejects.toThrow();
      expect(currentWork(host).assets).toEqual([]);
    },
    { ttsSynthesizer: synth },
  );
});

it('外部换词典后不能接受旧录音，撤销词典卡后可继续', async () => {
  await withMediaWork(
    async (host) => {
      const { edit, review, current } = harness(host);
      await review(await edit(add, {}));
      const b = await dub(host);
      const a = await edit(dict, {});
      await review(a);
      expect(current(b).planError).toContain('重新生成');
      await expect(review(b)).rejects.toThrow(/重新生成/);
      await review(a, 'undo');
      await review(b);
    },
    { ttsSynthesizer: async () => tone() },
  );
});

it.each(['整片', '单卡'])('%s旧接受请求不能接受并发调参后的内容', async (kind) => {
  await withMediaWork(async (host) => {
    const { current, whole, review } = harness(host);
    const a = await propose(host, [add], [slider(['range', 'endTick'], 270000)]);
    await whole([a], 'preview');
    const request = {
      ...(kind === '整片'
        ? { type: 'review_plan', planId: a.plan?.id, cardIds: [a.cardId] }
        : { type: 'review_card', cardId: a.cardId }),
      action: 'accept',
      reviewVersion: current(a).reviewVersion,
    };
    const tune = host.dispatch({
      type: 'tune_card',
      cardId: a.cardId,
      paramId: 'time',
      value: 60000,
    });
    const accept = host.dispatch(request);
    await Promise.all([tune, expect(accept).rejects.toThrow('重新审阅')]);
    expect(current(a).status).toBe('pending');
    expect(current(a).reviewVersion).not.toBe(request.reviewVersion);
    await review(a);
  });
});

it.each(['整片', '单卡'])('%s旧删除请求不能删除同 ID 重建的片段，缺版本也拒绝', async (kind) => {
  await withMediaWork(async (host) => {
    const { edit, review, current } = harness(host);
    await review(await edit(add, {}));
    const remove = { type: 'remove_clip', clipId: 'line' };
    const a = await edit(remove, kind === '单卡' ? {} : { plan: '初稿' });
    const request = {
      ...(a.plan
        ? { type: 'review_plan', planId: a.plan.id, cardIds: [a.cardId] }
        : { type: 'review_card', cardId: a.cardId }),
      action: 'accept',
    };
    const previous = current(a).reviewVersion;
    await review(await edit(remove, {}));
    await review(await edit({ ...add, clip: voiceClip('line', '全新正文') }, {}));
    await expect(host.dispatch({ ...request, reviewVersion: previous })).rejects.toThrow(
      '重新审阅',
    );
    await expect(host.dispatch(request)).rejects.toThrow();
    expect(current(a).status).toBe('pending');
    expect(currentWork(host).tracks.flatMap((t) => t.clips)).toHaveLength(1);
  });
});

it.each(['等长改写', '同内容换文件', '替换后写日志失败'])(
  '归档后%s，整组不提交且不删除外来文件',
  async (fault) => {
    await withMediaWork(async (host, directory) => {
      const { edit, bgm, whole, current } = harness(host);
      const a = await edit(add);
      const b = await bgm();
      const index = host['current']?.editor.repo.index;
      if (!index) throw Error('缺少索引');
      const begin = index.beginReview.bind(index);
      const dir = join(directory, 'assets/generated');
      let target = '';
      let replacement: Buffer = Buffer.alloc(0);
      vi.spyOn(index, 'beginReview').mockImplementationOnce((entry) => {
        const name = readdirSync(dir).find((n) => !n.includes('draft'));
        if (!name) throw Error('未归档');
        target = join(dir, name);
        if (fault !== '替换后写日志失败') begin(entry);
        replacement = readFileSync(target);
        if (fault !== '同内容换文件') replacement[0] = 0;
        if (fault === '等长改写') writeFileSync(target, replacement);
        else {
          writeFileSync(target + '.tmp', replacement);
          renameSync(target + '.tmp', target);
        }
        if (fault === '替换后写日志失败') throw Error('日志失败');
      });
      await expect(whole([a, b])).rejects.toThrow(/归档|日志失败/);
      expect(readFileSync(target).equals(replacement)).toBe(true);
      expect(currentWork(host).assets).toEqual([]);
      expect(current(b).status).toBe('pending');
      expect(readdirSync(dir).some((n) => n.includes('draft'))).toBe(true);
    });
  },
);

it('工作台读取与导演抽帧均只采用进入试看时核验的源码', async () => {
  await withMediaWork(async (host, directory) => {
    const { edit, whole } = harness(host);
    const path = 'scenes/.staging/card.ts';
    const original = 'export function renderFrame(){return "ORIGINAL"}';
    writeFileSync(join(directory, path), original);
    const { card } = VideoToolSchemas.propose_timeline_edit.output.parse(
      await callDirector(host, 'propose_timeline_edit', {
        summary: '画面',
        plan: '初稿',
        stagingScenePaths: [path],
        commands: [
          {
            ...add,
            trackId: 'main',
            clip: {
              ...add.clip,
              takes: [{ id: 'a', label: 'A', payload: { kind: 'custom_scene', path, props: {} } }],
            },
          },
        ],
      }),
    );
    const b = await edit(independent);
    await whole([card, b], 'preview');
    const compiled = await host.readCustomScene(path);
    expect(host['current']?.editor.previewCard(card.cardId).stagedSources.get(path)).toBe(original);
    writeFileSync(join(directory, path), original.replace('ORIGINAL', 'ALTERED'));
    expect(await host.readCustomScene(path)).toBe(compiled);
    expect(await host.readCustomSceneSource(path)).toBe(original);
    writeFileSync(join(directory, path), original);
    await whole([card, b]);
  });
});

it.each([add, { ...add, clip: voiceClip('other', '另一段') }])(
  '取代前卡丢失词节点或目标片段，后卡点名失效引用 $clip.id',
  async (replacement) => {
    await withMediaWork(async (host) => {
      const { edit, current, review } = harness(host);
      const a = await edit(lineWithWord);
      const b = await edit(anchored);
      await edit(replacement, { supersedesCardId: a.cardId });
      expect(current(b)).toMatchObject({
        status: 'withdrawn',
        withdrawnReason: expect.stringMatching(/line.*word/),
      });
      await expect(review(b)).rejects.toThrow();
    });
  },
);

it('前卡接受后调参保留词锚依赖，撤销前卡时不能接受后卡', async () => {
  await withMediaWork(async (host) => {
    const { edit, current, review } = harness(host);
    const a = await edit(lineWithWord);
    const b = await propose(host, [anchored], [slider(['anchor', 'offsetTicks'], 0)]);
    await review(a);
    await host.dispatch({ type: 'tune_card', cardId: b.cardId, paramId: 'time', value: 6000 });
    expect(current(b).plan?.dependsOn).toEqual([a.cardId]);
    await review(a, 'undo');
    await expect(review(b)).rejects.toThrow();
    expect(current(b).planError).toBeTruthy();
  });
});

it('拒绝无关卡时保留外部改稿造成的过期配音卡和 WAV，撤销改稿后能采用', async () => {
  await withMediaWork(
    async (host, directory) => {
      const { edit, review, current } = harness(host);
      await review(await edit(add, {}));
      const a = await edit(independent);
      const b = await dub(host);
      const outside = await edit(change, {});
      await review(outside);
      expect(current(b).planError).toBeTruthy();
      await review(a, 'reject');
      expect(current(b).status).toBe('pending');
      expect(readdirSync(join(directory, '.linetest/pending-audio'))).toHaveLength(1);
      await review(outside, 'undo');
      await review(b);
    },
    { ttsSynthesizer: async () => tone() },
  );
});

it.each(['主画轨', '精华版'])('%s存在性与长度依赖支持自动接受档', async (kind) => {
  await withMediaWork(async (host) => {
    const { edit, review, current } = harness(host);
    const a = await edit(
      kind === '主画轨'
        ? { type: 'add_track', track: { id: 'main2', kind: 'main', title: '备选' } }
        : add,
    );
    await host.dispatch({ type: 'set_agent_permission_mode', mode: 'auto_accept_edits' });
    const b = await edit(
      kind === '主画轨' ? { type: 'remove_track', trackId: 'main' } : cutCommand,
    );
    expect(b.plan?.dependsOn).toEqual([a.cardId]);
    await expect(review(b)).rejects.toThrow('需先接受');
    await review(a);
    expect(current(b).status).toBe('pending');
    await review(b);
  });
});

it('自动接受在写清单前失败时不留下可接受的半成品', async () => {
  await withMediaWork(async (host) => {
    const repo = host['current']?.editor.repo;
    if (!repo) throw Error('缺少仓库');
    await host.dispatch({ type: 'set_agent_permission_mode', mode: 'auto_accept_edits' });
    vi.spyOn(repo.index, 'beginReview').mockImplementationOnce(() => {
      throw Error('故障注入');
    });
    await expect(harness(host).edit(add)).rejects.toThrow('故障注入');
    expect(repo.index.pendingCards()).toEqual([]);
  });
});

it('外部修改清单导致保存中断，重开保留草稿，回滚新归档', async () => {
  await withMediaWork(async (host, directory) => {
    const { edit, bgm, whole, current } = harness(host);
    const a = await edit(add);
    const b = await bgm();
    const index = host['current']?.editor.repo.index;
    if (!index) throw Error('缺少索引');
    const begin = index.beginReview.bind(index);
    vi.spyOn(index, 'beginReview').mockImplementationOnce((entry) => {
      begin(entry);
      const file = join(directory, 'linetest.json');
      writeFileSync(file, readFileSync(file, 'utf8') + '\n');
    });
    await expect(whole([a, b])).rejects.toThrow(/外部修改/);
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    expect(current(b).status).toBe('pending');
    const files = readdirSync(join(directory, 'assets/generated'));
    expect(files).toHaveLength(1);
    expect(files[0]).toContain('draft');
  });
});

it('清单和索引已提交，回收音频前中断，重开补清理后才结束日志', async () => {
  await withMediaWork(async (host, directory) => {
    const { edit, bgm, whole, current } = harness(host);
    const a = await edit(add);
    const b = await bgm();
    const index = host['current']?.editor.repo.index;
    if (!index) throw Error('缺少索引');
    vi.spyOn(index, 'releaseCardFiles').mockImplementationOnce(() => {
      throw Error('清理中断');
    });
    await expect(whole([a, b])).rejects.toThrow();
    expect(index.reviewIntent()).toBeTruthy();
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    expect(current(b).status).toBe('accepted');
    const files = readdirSync(join(directory, 'assets/generated'));
    expect(files).toHaveLength(1);
    expect(files[0]).not.toContain('draft');
    expect(host['current']?.editor.repo.index.reviewIntent()).toBeUndefined();
  });
});

it('整片试看提交后同步索引失败，立即退出试看，快照可安全读取', async () => {
  await withMediaWork(async (host) => {
    const { edit, whole } = harness(host);
    const a = await edit(add);
    const b = await edit(change);
    await whole([a, b], 'preview');
    const index = host['current']?.editor.repo.index;
    if (!index) throw Error('缺少索引');
    vi.spyOn(index, 'syncWork').mockImplementationOnce(() => {
      throw Error('同步失败');
    });
    await expect(whole([a, b])).rejects.toThrow('重新打开');
    expect(host.getSnapshot().view.status).toBe('base');
    expect(currentWork(host).tracks.flatMap((t) => t.clips)).toHaveLength(1);
  });
});

it('独立后卡单独试看跳过受锁卡，依赖链只包含实际前置卡', async () => {
  await withMediaWork(async (host) => {
    const { edit, review } = harness(host);
    await review(await edit(add, {}));
    await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: 'line' } });
    const a = await edit(change);
    expect(a.status).toBe('blocked_by_lock');
    const b = await edit({
      type: 'add_track',
      track: { id: 'extra', kind: 'voice', title: '旁白' },
    });
    const c = await edit({ ...add, trackId: 'extra', clip: voiceClip('new', '预览') });
    expect(b.plan?.dependsOn).toEqual([]);
    await review(b, 'preview');
    await review(c, 'preview');
    const view = host.getSnapshot().view;
    expect(view.status === 'preview' && view.timeline.clips).toHaveLength(2);
  });
});

it('待审期间音色配置变更，旧配音不能采用，本地配置恢复可重试', async () => {
  await withMediaWork(
    async (host) => {
      const { edit, review, current } = harness(host);
      await review(await edit(add, {}));
      const profile = {
        id: 'voice',
        name: '测试',
        driver: 'system_say',
        enabled: true,
        voice: 'test',
      };
      await host.dispatch({ type: 'save_speech_profile', profile });
      await host.dispatch({ type: 'set_active_speech_profile', profileId: profile.id });
      const b = await dub(host);
      await host.dispatch({ type: 'save_speech_profile', profile: { ...profile, voice: 'other' } });
      expect(current(b).planError).toContain('重新生成');
      await expect(review(b)).rejects.toThrow(/音色|配置/);
      await host.dispatch({ type: 'save_speech_profile', profile });
      expect(current(b).planError).toBeUndefined();
      await review(b);
      const result = await callDirector(host, 'propose_narration', {
        mode: 'synthesize',
        plan: '初稿',
        summary: '指定音色',
        clipIds: ['line'],
        voice: 'fixed',
      });
      if (!('card' in result) || !result.card) throw Error('缺少配音卡');
      await host.dispatch({ type: 'save_speech_profile', profile: { ...profile, voice: 'other' } });
      await review(result.card);
    },
    { speechGateway: { saySynthesizer: async () => tone() } },
  );
});

it('工作台试看模板时原件变化不破坏快照，接受时仍核验原件', async () => {
  await withTemplateWork(async (host, directory) => {
    const { whole } = harness(host);
    const result = await callDirector(host, 'propose_scene', {
      kind: 'template',
      plan: '初稿',
      summary: '舞台',
      templateId: 'canvas_wish_pond_stage',
      startTick: 0,
    });
    if (!('card' in result) || !result.card?.stagingScenePaths[0]) throw Error('缺少模板');
    const path = result.card.stagingScenePaths[0];
    await whole([result.card], 'preview');
    const source = await host.readCustomSceneSource(path);
    writeFileSync(join(directory, path), '篡改模板');
    expect(host.getSnapshot().view.status).toBe('preview');
    expect(await host.readCustomSceneSource(path)).toBe(source);
    await expect(whole([result.card])).rejects.toThrow(/模板|候选/);
  });
});

it('整片接受后按卡撤销词典要点名配音卡，旧库缺生成基线时只能重做', async () => {
  await withMediaWork(
    async (host, directory) => {
      const { edit, review, whole, current } = harness(host);
      await review(await edit(add, {}));
      const a = await edit(dict);
      const b = await dub(host);
      await whole([a, b]);
      await expect(review(a, 'undo')).rejects.toThrow(formatShortCardId(b.cardId));
      await review(b, 'undo');
      const old = await dub(host);
      const index = host['current']?.editor.repo.index;
      const conditions = index?.cardConditions(old.cardId);
      if (!conditions?.narration || !index) throw Error('缺少配音基线');
      delete conditions.narration.generation;
      index.clearCardConditions(old.cardId);
      index.saveCardConditions(old.cardId, conditions);
      await host.dispatch({ type: 'close_work' });
      await host.dispatch({ type: 'open_work', directory });
      expect(current(old).planError).toContain('重新生成');
      await expect(review(old)).rejects.toThrow('重新生成');
      await review(old, 'reject');
    },
    { ttsSynthesizer: async () => tone() },
  );
});

it('批量散卡仅允许上一步接受无关卡，不能借同批的同 ID 重建跳过版本校验', async () => {
  await withMediaWork(async (host) => {
    const { edit, review, current } = harness(host);
    await review(await edit(add, {}));
    const remove = { type: 'remove_clip', clipId: 'line' };
    const a = await edit(independent, {});
    const b = await edit(remove, {});
    const rebuild = VideoToolSchemas.propose_timeline_edit.output.parse(
      await callDirector(host, 'propose_timeline_edit', {
        commands: [remove, { ...add, clip: voiceClip('line', '新片段') }],
        summary: '重建',
      }),
    ).card;
    const accept = (
      card: Pick<ModificationCard, 'reviewVersion' | 'cardId'>,
      acceptedBefore: string[],
    ) =>
      host.dispatch({
        type: 'review_card',
        action: 'accept',
        cardId: card.cardId,
        reviewVersion: card.reviewVersion,
        acceptedBefore,
      });
    const first = current(b);
    const second = current(rebuild);
    await review(a);
    await accept(second, [a.cardId]);
    await expect(accept(first, [a.cardId, rebuild.cardId])).rejects.toThrow('重新审阅');
    expect(current(b).status).toBe('pending');
  });
});

it('自动接受遇到外部清单变更，重新打开不留半成品', async () => {
  await withMediaWork(async (host, directory) => {
    await host.dispatch({ type: 'set_agent_permission_mode', mode: 'auto_accept_edits' });
    const manifest = join(directory, 'linetest.json');
    writeFileSync(manifest, readFileSync(manifest, 'utf8') + '\n');
    await expect(harness(host).edit(add)).rejects.toThrow('外部修改');
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    expect(host['current']?.editor.repo.index.pendingCards()).toEqual([]);
  });
});

it('取代挂靠卡只保留新命令用到的已接受依赖', async () => {
  await withMediaWork(async (host) => {
    const { edit, review } = harness(host);
    const a = await edit(lineWithWord);
    const b = await edit(anchored);
    await review(a);
    const c = await edit(anchored, { supersedesCardId: b.cardId });
    expect(c.plan?.dependsOn).toEqual([a.cardId]);
    const d = await edit(independent, { supersedesCardId: c.cardId });
    expect(d.plan?.dependsOn).toEqual([]);
    await review(a, 'undo');
    await review(d);
  });
});

it('原本已有备用主画轨时，删空主画轨无须接受另加的主轨', async () => {
  await withMediaWork(async (host) => {
    const { edit, review } = harness(host);
    const main = (id: string) => ({
      type: 'add_track',
      track: { id, kind: 'main', title: '备用' },
    });
    await review(await edit(main('backup'), {}));
    await edit(main('more'));
    const b = await edit({ type: 'remove_track', trackId: 'main' });
    expect(b.plan?.dependsOn).toEqual([]);
    await review(b);
  });
});

it('前卡锁定后待审配音仍记录词典依赖，快照禁用依赖卡试看', async () => {
  await withMediaWork(
    async (host) => {
      const { edit, review, current } = harness(host);
      await review(await edit(add, {}));
      const a = await edit(dict);
      const b = await dub(host);
      await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: 'line' } });
      expect(current(b).plan?.dependsOn).toEqual([a.cardId]);
      await review(a, 'reject');
      expect(current(b).status).toBe('withdrawn');
    },
    { ttsSynthesizer: async () => tone() },
  );
});

it('前卡受锁时快照禁用其依赖卡的试看，解锁后恢复', async () => {
  await withMediaWork(async (host) => {
    const { edit, review, current } = harness(host);
    await review(await edit(add, {}));
    const a = await edit(change);
    const b = await edit({ ...add, clip: voiceClip('other', '第二段', 300000) });
    await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: 'line' } });
    expect(current(b).previewBlockedReason).toContain(formatShortCardId(a.cardId));
    await expect(review(b, 'preview')).rejects.toThrow('定稿');
    await host.dispatch({ type: 'command', command: { type: 'unlock_clip', clipId: 'line' } });
    expect(current(b).previewBlockedReason).toBeUndefined();
    await review(b, 'preview');
  });
});

it.each([true, false])('试看语音批注必须完整落在正式作品内，整片方案 %s', async (wholePlan) => {
  await withMediaWork(async (host) => {
    const { edit, review, whole } = harness(host);
    await review(await edit({ ...add, clip: voiceClip('first', '开头', 0) }, {}));
    const card = await edit(
      { ...add, clip: voiceClip('tail', '片尾', 240000) },
      wholePlan ? { plan: '延长' } : {},
    );
    if (wholePlan) await whole([card], 'preview');
    else await review(card, 'preview');
    const current = host['current'];
    if (!current) throw Error('作品未打开');
    const source = current.acp['host'].referenceSource();
    const target = {
      workId: source.work.metadata.id,
      conversationId: host.getSnapshot().session.activeConversationId,
      previewId: card.plan?.id ?? card.cardId,
    };
    for (const range of [
      { startTick: 300000, endTick: 420000 },
      { startTick: 180000, endTick: 300000 },
    ]) {
      expect(() => resolveTurnReferences(source, [], '这里慢一点', { ...target, range })).toThrow(
        '这段还在待审修改里',
      );
      expect(current.editor.repo.work.annotations).toHaveLength(0);
    }
    const point = resolveTurnReferences(source, [], '这里停一下', {
      ...target,
      frameIndex: 150,
      direct: true,
    });
    expect(point.text).toContain('试看中的 5.0 秒');
    expect(current.editor.repo.work.annotations).toHaveLength(0);
    const range = { startTick: 60000, endTick: 240000 };
    const sent = resolveTurnReferences(source, [], '开头慢一点', { ...target, range });
    expect(sent.text).toContain('1.0–4.0 秒');
    expect(current.editor.repo.work.annotations).toMatchObject([
      { atTick: 60000, durationTicks: 180000 },
    ]);
  });
});

import { expect, it, vi } from 'vitest';
import { existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatShortCardId, VideoToolSchemas } from '@linetest/contracts';
import { compactModificationCard } from '../../../../acp-bridge/compact-tools.js';
import { publishedName } from '../../../infra/media/scene-files.js';
import {
  callDirector,
  currentWork,
  tone,
  voiceClip,
  withMediaWork,
  withTemplateWork,
} from '../../../__tests__/fixtures/media-fixtures.js';
import {
  add,
  change,
  dict,
  dubNarration as dub,
  independent,
  proposePlanEdit as propose,
  wholePlanHarness as harness,
} from './whole-plan-helpers.js';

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
    else await callDirector(host, 'edit_timeline', { withdrawCardId: a.cardId, reason: '重做' });
    expect(host.getSnapshot().view.status).toBe('base');
    const reason = '依赖的 ' + formatShortCardId(a.cardId) + ' 已被' + action;
    expect(current(b)).toMatchObject({ status: 'withdrawn', withdrawnReason: reason });
    expect(current(c).status).toBe('withdrawn');
    const { outline } = VideoToolSchemas.inspect_work.output.parse(
      await callDirector(host, 'inspect_work', {}),
    );
    expect(outline?.planCards).toContainEqual(
      expect.objectContaining({
        shortId: formatShortCardId(b.cardId),
        status: 'withdrawn',
        reason,
      }),
    );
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
    expect(VideoToolSchemas.edit_timeline.input.safeParse({ ...input, plan }).success).toBe(false);
  for (const target of [{ video: true }, {}, { atSec: [0], aspectRatio: '16:9' }]) {
    const args = { ...target, planId: 'plan' };
    expect(VideoToolSchemas.preview_canvas.input.safeParse(args).success).toBe(true);
    expect(
      VideoToolSchemas.preview_canvas.input.safeParse({ ...args, cardId: 'card' }).success,
    ).toBe(false);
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
      await host.dispatch({
        type: 'save_speech_profile',
        profile: {
          id: 'local',
          name: '本地配音',
          driver: 'mcp_speech',
          extra: { command: 'fixture' },
        },
      });
      const { edit, review } = harness(host);
      const first = await edit(add);
      const result = await callDirector(host, 'speak_narration', {
        synthesize: true,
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
    { speechGateway: { mcpSynthesizer: async () => ({ wav: tone() }) } },
  );
});

it('方案先设置变量、再绑定两张包装、改值，暂存改动和第二个正式文件冲突都阻止整组落地', async () => {
  await withTemplateWork(async (host, directory) => {
    const { edit, current, whole } = harness(host);
    const price = (value: number) =>
      edit({ type: 'set_variable', variable: { id: 'price', label: '售价', value } });
    const scene = async (atSec: number) => {
      const result = await callDirector(host, 'write_scene', {
        plan: '初稿',
        summary: '加入价格标签',
        track: 'overlay',
        templateId: 'overlay_price_tag',
        atSec,
        durationSec: 1,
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
    const b = await scene(1);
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
    const { card: badge, clipId } = VideoToolSchemas.write_scene.output.parse(
      await callDirector(host, 'write_scene', {
        templateId: 'overlay_news_bug',
        props: { title: '现场' },
        summary: '添加角标',
        plan: '初稿',
        track: 'overlay',
      }),
    );
    const second = await edit({
      type: 'set_anchor',
      clipId,
      anchor: { targetClipId: 'line', cueId: 'word', offsetTicks: 0 },
    });
    expect(second.plan?.dependsOn).toEqual([first.cardId, badge.cardId]);
    await review(second, 'preview');
    const view = host.getSnapshot().view;
    expect(
      view.status === 'preview' &&
        view.timeline.clips.find((c) => c.trackId === 'overlay')?.range.startTick,
    ).toBe(45000);
    await review(first);
    expect(current(second).plan?.dependsOn).toEqual([first.cardId, badge.cardId]);
    const cut = { id: 'short', title: '看点', segments: [{ startTick: 30000, endTick: 90000 }] };
    const a = await edit({ type: 'set_cut', cut });
    const b = await edit({ type: 'set_cut', cut: { ...cut, title: '看点回顾' } });
    expect(b.plan?.dependsOn).toEqual([a.cardId]);
    expect(b.commandContext?.[0]?.baseCut).toEqual(cut);
    await whole([badge, second, a, b]);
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

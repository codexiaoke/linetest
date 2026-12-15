import { referenceSource } from '../../../workbench/director-work-port.js';
import { expect, it, vi } from 'vitest';
import { readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatShortCardId, VideoToolSchemas, type ModificationCard } from '@linetest/contracts';
import { resolveTurnReferences } from '../../../agent/session/prompt-references.js';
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
  anchored,
  change,
  cutCommand,
  dict,
  dubNarration as dub,
  independent,
  lineWithWord,
  proposePlanEdit as propose,
  slider,
  wholePlanHarness as harness,
} from './whole-plan-helpers.js';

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
        driver: 'mcp_speech',
        extra: { command: 'fixture' },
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
    { speechGateway: { mcpSynthesizer: async () => ({ wav: tone() }) } },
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
    const source = referenceSource(host['ctx'], current);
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

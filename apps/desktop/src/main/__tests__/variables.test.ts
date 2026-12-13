import { expect, it } from 'vitest';
import { AutoEditBranches, formatShortCardId, VideoToolSchemas } from '@linetest/contracts';
import { acceptEdit, callDirector, currentWork, withTemplateWork } from './media-fixtures.js';

const ref = { $var: 'price' };
const price = (value: number | string) => ({
  type: 'set_variable',
  variable: { id: 'price', label: '售价', value },
});
const spec = {
  title: '参数',
  rows: [
    { name: '售价', value: ref, unit: '元' },
    { name: '重量', value: 56, unit: '克' },
  ],
};
const tag = { price: ref, originalPrice: ref };
const scene = (templateId: string, clipTitle: string, props: object, startTick = 0) => ({
  kind: 'template',
  summary: '加包装',
  templateId,
  clipTitle,
  trackId: 'overlay',
  startTick,
  durationTicks: 60000,
  props,
});
const edit = (...commands: unknown[]) => ({ summary: '调价', commands });

it('导演接受两处绑定，大纲按片段去重，详情同时给原参数和当前值，按卡撤销保留其他变量', async () => {
  await withTemplateWork(async (host) => {
    const change = async (value: number) =>
      acceptEdit(host, 'propose_timeline_edit', edit(price(value)));
    const undo = (cardId: string) => host.dispatch({ type: 'review_card', action: 'undo', cardId });
    const outline = async () =>
      VideoToolSchemas.get_work_outline.output.parse(
        await callDirector(host, 'get_work_outline', {}),
      );
    await expect(
      callDirector(host, 'propose_scene', scene('overlay_price_tag', '尾屏', tag)),
    ).rejects.toThrow(/尾屏.*props.price.*不存在/);
    await change(99);
    await acceptEdit(host, 'propose_scene', scene('overlay_spec_card', '参数卡', spec));
    await acceptEdit(host, 'propose_scene', scene('overlay_price_tag', '尾屏', tag, 60000));
    const [variable] = (await outline()).variables;
    const ids = currentWork(host)
      .tracks.find((t) => t.id === 'overlay')
      ?.clips.map((c) => c.id);
    expect(ids).toHaveLength(2);
    expect(variable).toEqual({ ...price(99).variable, clipIds: ids });
    const check = async (value: number) => {
      const takes = await Promise.all(
        (ids ?? []).map(async (clipId) => {
          const result = await callDirector(host, 'inspect_clip', { clipId });
          if (!('clip' in result)) throw new Error('没有片段');
          return result.clip.takes[0];
        }),
      );
      expect(takes[0]).toMatchObject({
        payload: { props: spec },
        resolvedProps: { ...spec, rows: [{ name: '售价', value, unit: '元' }, spec.rows[1]] },
      });
      expect(takes[1]).toMatchObject({
        payload: { props: tag },
        resolvedProps: { price: value, originalPrice: value, currency: '¥' },
      });
    };
    await check(99);
    await expect(callDirector(host, 'propose_timeline_edit', edit(price('错价')))).rejects.toThrow(
      /参数卡.*rows\[0\].value/,
    );
    const update = await change(199);
    expect(update.card?.summary).toBe('把「售价」改成 199，影响 2 处：参数卡、尾屏');
    expect(update.card?.commandContext?.[0]?.affectedClips?.map((c) => c.id)).toEqual(ids);
    await check(199);
    const later = await change(299);
    if (!update.card || !later.card) throw new Error('缺少改价卡');
    await expect(undo(update.card.cardId)).rejects.toThrow(formatShortCardId(later.card.cardId));
    await undo(later.card.cardId);
    await acceptEdit(
      host,
      'propose_timeline_edit',
      edit({ type: 'set_variable', variable: { id: 'name', label: '型号', value: 'V2' } }),
    );
    await acceptEdit(
      host,
      'propose_timeline_edit',
      edit({ type: 'move_clip', clipId: ids?.[1], trackId: 'overlay', startTick: 120000 }),
    );
    await undo(update.card.cardId);
    expect(
      currentWork(host).tracks.find((t) => t.id === 'overlay')?.clips[1]?.range.startTick,
    ).toBe(120000);
    await check(99);
    expect((await outline()).variables.map((v) => v.value)).toEqual([99, 'V2']);
    const removal = await acceptEdit(
      host,
      'propose_timeline_edit',
      edit({ type: 'remove_variable', variableId: 'name' }),
    );
    if (!removal.card) throw new Error('缺少删除卡');
    expect((await outline()).variables.map((v) => v.id)).toEqual(['price']);
    await undo(removal.card.cardId);
    expect((await outline()).variables.map((v) => v.value)).toEqual([99, 'V2']);
  });
});

it('新增引用阻止单独撤销，待审卡随元素定稿复核，事后加锁也不能借撤销改值', async () => {
  await withTemplateWork(async (host) => {
    const accept = async (command: unknown) => {
      const { card } = await acceptEdit(host, 'propose_timeline_edit', edit(command));
      if (!card) throw new Error('缺少修改卡');
      return card.cardId;
    };
    const undo = (cardId: string) => host.dispatch({ type: 'review_card', cardId, action: 'undo' });
    const created = await accept(price(90));
    const object = {
      kind: 'metric_hud',
      id: 'm',
      title: '价目',
      metrics: [{ id: 'p', label: '现价', value: ref }],
    };
    const payload = { kind: 'primitive_scene', objects: [object], actions: [] };
    const clip = {
      id: 'menu',
      title: '开场报价',
      range: { startTick: 0, endTick: 60000 },
      takes: [{ id: 'a', label: '正片', payload }],
      activeTakeId: 'a',
    };
    const added = await accept({ type: 'add_clip', trackId: 'main', clip });
    await expect(undo(created)).rejects.toThrow(formatShortCardId(added));
    const updated = await accept(price(199));
    const second = await accept({
      type: 'add_take',
      clipId: 'menu',
      take: { id: 'b', label: '备选', payload },
    });
    await expect(undo(updated)).rejects.toThrow(formatShortCardId(second));
    await undo(second);
    const result = await callDirector(host, 'inspect_clip', { clipId: 'menu' });
    if (!('clip' in result)) throw new Error('缺少片段');
    expect(result.clip.takes[0]).toMatchObject({
      payload,
      resolvedObjects: [{ metrics: [{ value: 199 }] }],
    });
    const pending = VideoToolSchemas.propose_timeline_edit.output.parse(
      await callDirector(host, 'propose_timeline_edit', edit(price(299))),
    );
    await host.dispatch({
      type: 'command',
      command: { type: 'lock_clip', clipId: 'menu', elementId: 'm' },
    });
    await expect(undo(updated)).rejects.toThrow(/定稿.*开场报价/);
    await expect(
      host.dispatch({ type: 'review_card', action: 'accept', cardId: pending.card.cardId }),
    ).rejects.toThrow(/定稿.*开场报价/);
    const blocked = VideoToolSchemas.propose_timeline_edit.output.parse(
      await callDirector(host, 'propose_timeline_edit', edit(price(399))),
    );
    expect(blocked.card.status).toBe('blocked_by_lock');
    expect(blocked.variableClips).toEqual([{ title: '开场报价', id: 'menu', locked: true }]);
    expect(blocked.card.summary).toContain('开场报价（已定稿）');
    expect(currentWork(host).variables?.[0]?.value).toBe(199);
  });
});

it('分镜与原位替换保留原理模板的多阶段引用，修改后所有候选返回新值', async () => {
  await withTemplateWork(async (host) => {
    const title = (value: string) => ({
      type: 'set_variable',
      variable: { id: 'name', label: '型号', value },
    });
    await acceptEdit(host, 'propose_timeline_edit', edit(title('L2')));
    const name = { $var: 'name' };
    const props = {
      stages: [
        {
          at: 0,
          props: { title: name, producer: '甲', tokens: [{ state: 'accepted', text: name }] },
        },
      ],
    };
    const templateId = 'principle_token_stream';
    const visual = { kind: 'template', templateId, props };
    const draft = await acceptEdit(host, 'propose_auto_edit', {
      kind: 'storyboard_draft',
      summary: '讲解新型号',
      packId: 'tech_explainer_scifi',
      includeBgm: false,
      scenes: [{ title: '原理', visual }],
    });
    const [clipId] = AutoEditBranches.storyboard_draft.output.parse(draft).createdMainClipIds;
    await acceptEdit(host, 'propose_scene', { ...visual, clipId, summary: '换一个版本' });
    await acceptEdit(host, 'propose_timeline_edit', edit(title('S3')));
    const result = await callDirector(host, 'inspect_clip', { clipId, includeAllTakes: true });
    if (!('clip' in result)) throw new Error('缺少片段');
    expect(result.clip.takes).toHaveLength(2);
    for (const take of result.clip.takes)
      expect(take).toMatchObject({
        payload: { props },
        resolvedProps: { stages: [{ at: 0, props: { title: 'S3', tokens: [{ text: 'S3' }] } }] },
      });
    await expect(
      callDirector(host, 'propose_timeline_edit', edit(title('字'.repeat(100)))),
    ).rejects.toThrow(/原理.*stages\[0\].props.title/);
  });
});

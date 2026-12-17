import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildWorkTemplate } from '../../templates/stage/scene-templates.js';
import { expect, it } from 'vitest';
import { EditProposalSchema, formatShortCardId, VideoToolSchemas } from '@linetest/contracts';
import {
  acceptCardRequest,
  reviewVersion,
  acceptEdit,
  callDirector,
  currentWork,
  withTemplateWork,
} from '../../../__tests__/fixtures/media-fixtures.js';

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
const scene = (templateId: string, title: string, props: object, atSec = 0) => ({
  summary: '加包装',
  templateId,
  title,
  track: 'overlay',
  atSec,
  durationSec: 1,
  props,
});
const edit = (...commands: unknown[]) => ({ summary: '调价', commands });

async function checkPrices(host: Parameters<typeof callDirector>[0], ids: string[], value: number) {
  const { clips } = VideoToolSchemas.inspect_work.output.parse(
    await callDirector(host, 'inspect_work', { clipIds: ids }),
  );
  if (!clips) throw Error('没有片段');
  const takes = clips.map(({ clip }) => clip.takes[0]);
  expect(takes[0]).toMatchObject({
    payload: { props: spec },
    resolvedProps: { ...spec, rows: [{ name: '售价', value, unit: '元' }, spec.rows[1]] },
  });
  expect(takes[1]).toMatchObject({
    payload: { props: tag },
    resolvedProps: { price: value, originalPrice: value, currency: '¥' },
  });
}

it('导演接受两处绑定，大纲按片段去重，详情同时给原参数和当前值，按卡撤销保留其他变量', async () => {
  await withTemplateWork(async (host) => {
    const change = async (value: number) =>
      acceptEdit(host, 'edit_timeline', {
        summary: '调价',
        ops: [{ op: 'set_style', variables: [price(value).variable] }],
      });
    const undo = (cardId: string) => host.dispatch({ type: 'review_card', action: 'undo', cardId });
    const outline = async () => {
      const { outline } = VideoToolSchemas.inspect_work.output.parse(
        await callDirector(host, 'inspect_work', {}),
      );
      if (!outline) throw Error('缺少作品大纲');
      return outline;
    };
    await expect(
      callDirector(host, 'write_scene', scene('overlay_price_tag', '尾屏', tag)),
    ).rejects.toThrow(/尾屏.*props.price.*不存在/);
    await change(99);
    await acceptEdit(host, 'write_scene', scene('overlay_spec_card', '参数卡', spec));
    await acceptEdit(host, 'write_scene', scene('overlay_price_tag', '尾屏', tag, 1));
    const [variable] = (await outline()).variables;
    const ids =
      currentWork(host)
        .tracks.find((t) => t.id === 'overlay')
        ?.clips.map((c) => c.id) ?? [];
    expect(ids).toHaveLength(2);
    expect(variable).toEqual({ ...price(99).variable, clipIds: ids });
    const check = (value: number) => checkPrices(host, ids, value);
    await check(99);
    await expect(callDirector(host, 'edit_timeline', edit(price('错价')))).rejects.toThrow(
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
      'edit_timeline',
      edit({ type: 'set_variable', variable: { id: 'name', label: '型号', value: 'V2' } }),
    );
    await acceptEdit(
      host,
      'edit_timeline',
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
      'edit_timeline',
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
      const { card } = await acceptEdit(host, 'edit_timeline', edit(command));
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
    const { clips } = VideoToolSchemas.inspect_work.output.parse(
      await callDirector(host, 'inspect_work', { clipId: 'menu' }),
    );
    expect(clips?.[0]?.clip.takes[0]).toMatchObject({
      payload,
      resolvedObjects: [{ metrics: [{ value: 199 }] }],
    });
    const pending = VideoToolSchemas.edit_timeline.output.options[0].parse(
      await callDirector(host, 'edit_timeline', edit(price(299))),
    );
    await host.dispatch({
      type: 'command',
      command: { type: 'lock_clip', clipId: 'menu', elementId: 'm' },
    });
    await expect(undo(updated)).rejects.toThrow(/定稿.*开场报价/);
    await expect(host.dispatch(acceptCardRequest(host, pending.card.cardId))).rejects.toThrow(
      /定稿.*开场报价/,
    );
    const blocked = VideoToolSchemas.edit_timeline.output.options[0].parse(
      await callDirector(host, 'edit_timeline', edit(price(399))),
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
    await acceptEdit(host, 'edit_timeline', edit(title('L2')));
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
    const visual = { templateId, props };
    const { clipId } = VideoToolSchemas.write_scene.output.parse(
      await acceptEdit(host, 'write_scene', { ...visual, summary: '讲解新型号', title: '原理' }),
    );
    await acceptEdit(host, 'write_scene', { ...visual, clipId, summary: '换一个版本' });
    await acceptEdit(host, 'edit_timeline', edit(title('S3')));
    const { clips } = VideoToolSchemas.inspect_work.output.parse(
      await callDirector(host, 'inspect_work', { clipId, includeAllTakes: true }),
    );
    const takes = clips?.[0]?.clip.takes;
    if (!takes) throw Error('缺少片段');
    expect(takes).toHaveLength(2);
    for (const take of takes)
      expect(take).toMatchObject({
        payload: { props },
        resolvedProps: { stages: [{ at: 0, props: { title: 'S3', tokens: [{ text: 'S3' }] } }] },
      });
    await expect(
      callDirector(host, 'edit_timeline', edit(title('字'.repeat(100)))),
    ).rejects.toThrow(/原理.*stages\[0\].props.title/);
  });
});

it.each([undefined, '初稿'])('同卡移除再恢复模板无法改动定稿价签，方案 %s', async (plan) => {
  await withTemplateWork(async (host) => {
    await acceptEdit(host, 'edit_timeline', edit(price(100)));
    await acceptEdit(host, 'write_scene', scene('overlay_price_tag', '尾屏价签', tag));
    const clip = currentWork(host).tracks.find((t) => t.id === 'overlay')?.clips[0];
    const take = clip?.takes[0];
    if (!clip || !take) throw Error('缺少模板');
    const clipId = clip.id;
    const backup = {
      type: 'add_take',
      clipId,
      take: { ...take, id: 'b', payload: { kind: 'primitive_scene', objects: [], actions: [] } },
    };
    if (!plan) await acceptEdit(host, 'edit_timeline', edit(backup));
    await host.dispatch({
      type: 'command',
      command: { type: 'lock_clip', clipId, elementId: 'price' },
    });
    const propose = async (...commands: unknown[]) =>
      VideoToolSchemas.edit_timeline.output.options[0].parse(
        await callDirector(host, 'edit_timeline', { ...edit(...commands), plan }),
      ).card;
    // 只有前序方案卡中有备用候选，漏用方案投影时根本无法移除唯一候选。
    const first = plan ? await propose(backup) : undefined;
    const blocked = await propose(
      { type: 'remove_take', clipId, takeId: take.id },
      price(2699),
      { type: 'add_take', clipId, take },
      { type: 'switch_take', clipId, takeId: take.id },
    );
    expect(blocked.status).toBe('blocked_by_lock');
    for (const action of ['preview', 'accept']) {
      const request = first
        ? { type: 'review_plan', planId: first.plan?.id, cardIds: [first.cardId, blocked.cardId] }
        : { type: 'review_card', cardId: blocked.cardId };
      await expect(
        host.dispatch({ ...request, action, reviewVersion: reviewVersion(host, blocked.cardId) }),
      ).rejects.toThrow(/定稿.*尾屏价签/);
    }
    expect(currentWork(host).variables).toEqual([price(100).variable]);
  });
});

it.each(['scenes/', 'scenes/.staging/'])(
  '通用提案不能给手写源码伪造模板身份或版本 %s',
  async (dir) => {
    await withTemplateWork(async (host, directory) => {
      await acceptEdit(host, 'edit_timeline', edit(price(100)));
      const path = dir + 'fake.ts';
      const payload = {
        kind: 'custom_scene',
        path,
        runtime: 'canvas2d',
        templateId: 'overlay_price_tag',
        props: tag,
      };
      const clip = {
        id: 'tag',
        title: '价签',
        range: { startTick: 0, endTick: 60000 },
        activeTakeId: 'a',
        takes: [{ id: 'a', label: '价签', payload }],
      };
      const input = edit({ type: 'add_clip', trackId: 'overlay', clip });
      const editor = host['current']?.editor;
      if (!editor) throw Error('缺少作品编辑器');
      const propose = async () => {
        // 暂存源码的登记属于领域提案，正式源码仍走导演的通用命令入口。
        if (dir === 'scenes/.staging/')
          return editor.propose(EditProposalSchema.parse({ ...input, stagingScenePaths: [path] }));
        return VideoToolSchemas.edit_timeline.output.options[0].parse(
          await callDirector(host, 'edit_timeline', input),
        ).card;
      };
      const code = buildWorkTemplate(
        'overlay_price_tag',
        tag,
        currentWork(host).variables,
        '价签',
      ).code;
      for (const source of [
        'export function renderFrame(){return "<svg/>"}',
        code.replace(/^.*\n/, '// @linetest-template overlay_price_tag@1\n'),
        code + '\n// 手写修改',
        code.replace('const layouts = ', 'const layouts = (alert(), '),
      ]) {
        writeFileSync(join(directory, path), source);
        await expect(propose()).rejects.toThrow(/模板/);
      }
      writeFileSync(join(directory, path), code);
      payload.runtime = 'svg';
      await expect(propose()).rejects.toThrow(/模板/);
      payload.runtime = 'canvas2d';
      const card = await propose();
      writeFileSync(join(directory, path), code + '\n// 待审期间替换了文件');
      for (const action of ['preview', 'accept'])
        await expect(
          host.dispatch({
            type: 'review_card',
            cardId: card.cardId,
            action,
            reviewVersion: reviewVersion(host, card.cardId),
          }),
        ).rejects.toThrow(/模板|暂存候选/);
    });
  },
);

it('自动选位不能借用其他位置的静态源码，静态价签也不能直接补绑定', async () => {
  await withTemplateWork(async (host) => {
    await acceptEdit(host, 'edit_timeline', edit(price(100)));
    const props = { price: 100, placement: 'top_right' };
    await acceptEdit(host, 'write_scene', scene('overlay_price_tag', '价签', props));
    const clip = currentWork(host).tracks.find((t) => t.id === 'overlay')?.clips[0];
    const take = clip?.takes[0];
    if (!clip || !take) throw Error('缺少价签');
    for (const change of [{ placement: 'center' }, { price: ref }]) {
      const payload = { ...take.payload, props: { ...props, ...change } };
      await expect(
        callDirector(
          host,
          'edit_timeline',
          edit({ type: 'add_take', clipId: clip.id, take: { ...take, id: 'b', payload } }),
        ),
      ).rejects.toThrow(/模板.*重新生成/);
    }
  });
});

it('部件标注固化布局的旧源码不能直接补绑定，专用入口重新物化后可以改值', async () => {
  await withTemplateWork(async (host) => {
    await acceptEdit(host, 'edit_timeline', edit(price(0.3)));
    const props = { x: 0.3, y: 0.5, title: '按键' };
    await acceptEdit(host, 'write_scene', scene('overlay_part_callout', '侧键', props));
    const clip = currentWork(host).tracks.find((t) => t.id === 'overlay')?.clips[0];
    const take = clip?.takes[0];
    if (!clip || !take) throw Error('缺少部件标注');
    const bound = { ...props, x: ref };
    const candidate = { ...take, id: 'b', payload: { ...take.payload, props: bound } };
    await expect(
      callDirector(
        host,
        'edit_timeline',
        edit({ type: 'add_take', clipId: clip.id, take: candidate }),
      ),
    ).rejects.toThrow(/模板/);
    await acceptEdit(host, 'write_scene', {
      templateId: 'overlay_part_callout',
      summary: '跟随坐标',
      clipId: clip.id,
      props: bound,
    });
    await acceptEdit(host, 'edit_timeline', edit(price(0.6)));
    expect(currentWork(host).variables).toEqual([price(0.6).variable]);
    // 已绑定源码中的独立试跑坐标仍为 0.3，正常准备时会代入最新的 0.6。
    const dynamic = currentWork(host)
      .tracks.find((t) => t.id === 'overlay')
      ?.clips[0]?.takes.at(-1);
    if (!dynamic) throw Error('缺少已绑定候选');
    await acceptEdit(
      host,
      'edit_timeline',
      edit({ type: 'add_take', clipId: clip.id, take: { ...dynamic, id: 'copy' } }),
    );
  });
});

it('重新打开旧作品时手写 JSON 的 $var 原样保留，删除同名变量不影响它', async () => {
  await withTemplateWork(async (host, directory) => {
    const work = currentWork(host);
    const props = { config: ref };
    const payload = { kind: 'custom_scene', path: 'scenes/legacy.ts', props };
    const clip = {
      id: 'legacy',
      title: '旧画面',
      range: { startTick: 0, endTick: 60000 },
      activeTakeId: 'a',
      takes: [{ id: 'a', label: '原版', payload }],
    };
    const tracks = work.tracks.map((track) =>
      track.kind === 'main' ? { ...track, clips: [clip] } : track,
    );
    await host.dispatch({ type: 'close_work' });
    writeFileSync(join(directory, payload.path), 'export function renderFrame(){return "<svg/>"}');
    writeFileSync(
      join(directory, 'linetest.json'),
      JSON.stringify({ ...work, tracks, variables: [price(99).variable] }),
    );
    await host.dispatch({ type: 'open_work', directory });
    await acceptEdit(host, 'edit_timeline', edit({ type: 'remove_variable', variableId: 'price' }));
    expect(
      currentWork(host).tracks.find((t) => t.kind === 'main')?.clips[0]?.takes[0]?.payload,
    ).toEqual(payload);
  });
});

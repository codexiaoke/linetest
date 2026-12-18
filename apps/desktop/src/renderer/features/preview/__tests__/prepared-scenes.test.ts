import { afterEach, expect, it, vi } from 'vitest';
import * as runtime from '@linetest/scene-runtime';
import { fixture } from '../../../shared/testing';
import { prepareProjection } from '../hooks/usePreparedScenes';

afterEach(() => vi.restoreAllMocks());

it('从设置返回只复用同一作品与时间轴，不跨快照复用场景', async () => {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error('缺少作品');
  const { work, timeline } = view;
  const build = vi.spyOn(runtime, 'prepareWorkScenes');
  const first = prepareProjection(work, timeline);
  expect(prepareProjection(work, timeline)).toBe(first);
  const prepared = await first;
  expect(await prepareProjection(work, timeline)).toBe(prepared);
  expect(build).toHaveBeenCalledOnce();
  expect(await prepareProjection({ ...work }, timeline)).not.toBe(prepared);
  expect(await prepareProjection(work, { ...timeline })).not.toBe(prepared);
  expect(build).toHaveBeenCalledTimes(3);
});

it('准备失败后能重试，过期任务的失败不会删除新任务', async () => {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error('缺少作品');
  const work = { ...view.work };
  const timeline = view.timeline;
  const build = vi.spyOn(runtime, 'prepareWorkScenes');
  build.mockRejectedValueOnce(Error('首次失败'));
  await expect(prepareProjection(work, timeline)).rejects.toThrow('首次失败');
  build.mockRejectedValueOnce(Error('旧任务'));
  const old = prepareProjection(work, timeline);
  const next = { ...timeline };
  const fresh = prepareProjection(work, next);
  await expect(old).rejects.toThrow('旧任务');
  expect(prepareProjection(work, next)).toBe(fresh);
  await fresh;
  expect(build).toHaveBeenCalledTimes(3);
});

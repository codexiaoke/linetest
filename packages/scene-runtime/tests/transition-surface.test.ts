import { expect, it, vi } from 'vitest';
import { SurfaceHost } from '../src/browser.js';
import { evalFrame, prepareWorkScenes } from '../src/index.js';
import { clip, timelineFor, track, wide, workFor } from './fixtures.js';

it('画布宿主乱序重算前镜，越界回退只重绘末帧且不改变正常帧错误', async () => {
  const shot = (id: string, start: number) =>
    clip(
      id,
      {
        kind: 'custom_scene',
        runtime: 'canvas2d',
        path: 'scenes/a.ts',
        props: {},
      },
      start,
      start + 60000,
    );
  const work = workFor(track('main', shot('a', 20000), shot('b', 80000)));
  work.transitions = [
    { id: 't', kind: 'fade', durationTicks: 24000, fromClipId: 'a', toClipId: 'b' },
  ];
  const prepared = await prepareWorkScenes(work, timelineFor(work));
  const surface = (frame: number) => {
    const result = evalFrame(prepared, frame, wide).layers[0]?.surface;
    if (!result) throw Error('缺少画布');
    return result;
  };
  const fillRect = vi.fn();
  const ctx = { fillRect, setTransform: vi.fn(), clearRect: vi.fn(), drawImage: vi.fn() };
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
  const host = new SurfaceHost();
  const source = `export function setup(env){return env.totalFrames;}
    export function renderFrame(ctx,state){
      ctx.ctx2d.fillRect(ctx.frameIndex, ctx.localFrame, ctx.timeSec, state);
    }`;
  const legacy = source.replace(
    'ctx.ctx2d',
    "if(ctx.localFrame>=state) throw Error('越界');ctx.ctx2d",
  );
  const consume = (_canvas: HTMLCanvasElement, fallback: boolean) => fallback;
  try {
    for (const i of [46, 40, 46]) {
      expect(await host.withRenderedFrame(surface(i), source, consume)).toBe(false);
      expect(fillRect).toHaveBeenLastCalledWith(i, i - 10, (i - 10) / 30, 30);
    }
    expect(await host.withRenderedFrame(surface(46), legacy, consume)).toBe(true);
    expect(fillRect).toHaveBeenLastCalledWith(39, 29, 29 / 30, 30);
    await expect(
      host.withRenderedFrame(
        surface(39),
        "export function renderFrame(){ throw Error('原错误') }",
        consume,
      ),
    ).rejects.toThrow('原错误');
  } finally {
    host.dispose();
    vi.unstubAllGlobals();
  }
});

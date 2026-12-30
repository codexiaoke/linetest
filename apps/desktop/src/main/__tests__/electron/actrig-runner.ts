import assert from 'node:assert/strict';
import { app, nativeImage } from 'electron';
import { DEFAULT_WORK_VISUAL_THEME } from '@linetest/contracts';
import { withRasterizer } from '../../domains/export/index.js';

app.setPath('userData', process.cwd());
app.on('window-all-closed', () => {});

const code = `export function setup(env) {
  return env.motion.actrig.resolve(env.props.actrig);
}
export function renderFrame(ctx, action) {
  ctx.clear('#123456');
  ctx.drawActors([ctx.motion.actrig.sample(action,ctx.timeSec)]);
}`;

async function run() {
  const viewport = { widthPx: 640, heightPx: 360, aspectRatio: '16:9' } as const;
  await withRasterizer(viewport, new AbortController().signal, async ({ callPage }) => {
    assert(callPage);
    const actrig = ['挥手致意', '转身回望'];

    const frame = async (index: number, portrait = false) => {
      const spec = {
        clipId: 'actor',
        path: 'scenes/actor.ts',
        runtime: 'canvas2d',
        frameIndex: index,
        localFrame: index,
        totalFrames: 237,
        progress: index / 236,
        timeSec: index / 30,
        width: portrait ? 360 : 640,
        height: portrait ? 640 : 360,
        fps: { numerator: 30, denominator: 1 },
        theme: DEFAULT_WORK_VISUAL_THEME,
        props: { actrig },
      } as const;
      if (index === 45 && !portrait) {
        assert.deepEqual(await callPage('inspectActrigScene', spec, code), []);
        const dynamic = `export function setup(env){
          const rig=env.motion.actrig
          return rig.resolve({name:'接应',duration:1,tracks:{root:[[0,[0,-9,0]]],leftFoot:[[0,[12,0,0]],[1,[12,0,12]]]}})
        }
        export function renderFrame(ctx,m){
          const rig=ctx.motion.actrig
          const character=rig.defineCharacter({number:11,top:'long'})
          ctx.drawActors([rig.sample(m,ctx.timeSec,{character})],{elevation:12})
        }`;
        const scene = { ...spec, props: {} };
        const result = await callPage('inspectActrigScene', scene, dynamic);
        assert(result.some((x) => x.code === 'FOOT_SLIDE' && x.message.includes('接应')));
        const repaired = dynamic.replace('rig.sample(m,', 'rig.sample(rig.plantFeet(m),');
        const after = await callPage('inspectActrigScene', scene, repaired);
        assert(!after.some((x) => x.code === 'FOOT_SLIDE'));

        // 验证 0.7.5 参数化人体 + 连续抓杯 + cups 遮挡在真实离屏页的诊断与渲染确定性。
        const cupScene = `export function setup(env){
          const rig=env.motion.actrig
          const actor=rig.defineHuman({heightCm:192,weightKg:86,character:{top:'tee',bottom:'pants',shirt:'#216b63'}})
          const action=rig.resolve({name:'端杯',duration:1,tracks:{rightWrist:[[0,[-18,-32,35]]]}})
          return {actor,action}
        }
        export function renderFrame(ctx,{actor,action}){
          const rig=ctx.motion.actrig
          ctx.clear('#123456')
          const base=rig.sample(action,ctx.timeSec,actor)
          const sc=base.scale
          const cup={center:[-22*sc,118*sc,34*sc],radius:4*sc,height:12*sc}
          const held=rig.gripCup(base,{...cup,side:'right',weight:Math.min(1,ctx.progress*2)})
          ctx.drawActors([held],{center:[0,115*sc,12*sc],heightCm:175,elevation:10,cups:[cup]})
        }`;
        const cupSpec = {
          ...spec,
          props: {},
          localFrame: 15,
          totalFrames: 30,
          progress: 0.5,
          timeSec: 0.5,
        };
        assert.deepEqual(await callPage('inspectActrigScene', cupSpec, cupScene), []);
        const badCup = cupScene.replace('[-22*sc,118*sc,34*sc]', '[-220,120,30]');
        const badCupDiag = await callPage('inspectActrigScene', cupSpec, badCup);
        assert(badCupDiag.some((x) => x.code === 'OUT_OF_REACH' && x.message.includes('抓杯')));
        const cupUrl = await callPage('renderSurfaceFrame', cupSpec, cupScene);
        const cupBmp = nativeImage.createFromDataURL(cupUrl).toBitmap();
        assert.deepEqual(cupBmp.subarray(0, 4), Buffer.from([0x56, 0x34, 0x12, 255]));
        assert(!cupBmp.equals(Buffer.alloc(cupBmp.length, cupBmp.subarray(0, 4))));
        await callPage('renderSurfaceFrame', { ...cupSpec, width: 360, height: 640 }, cupScene);
        const cupAgain = nativeImage
          .createFromDataURL(await callPage('renderSurfaceFrame', cupSpec, cupScene))
          .toBitmap();
        assert(cupBmp.equals(cupAgain), '抓杯场景切换画幅再跳回同一帧，像素应当一致');
      }
      const url = await callPage('renderSurfaceFrame', spec, code);
      const bitmap = nativeImage.createFromDataURL(url).toBitmap();
      // 宿主允许先画场景，人物层不能清掉背景，也不能只留下背景。
      const corner = bitmap.subarray(0, 4);
      assert.deepEqual(corner, Buffer.from([0x56, 0x34, 0x12, 255]));
      assert(!bitmap.equals(Buffer.alloc(bitmap.length, corner)));
      return bitmap;
    };
    const wave = await frame(45);
    assert(!wave.equals(await frame(162)));
    await frame(80, true);
    assert(wave.equals(await frame(45)), '切换画幅再跳回同一帧，人物像素应当一致');
  });
}

app
  .whenReady()
  .then(run)
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );

import { describe, expect, it } from 'vitest';
import { CustomSceneRuntimeSchema } from '@linetest/contracts';
import {
  compileCustomSceneModule,
  evalFrame,
  inspectFrameLayout,
  evaluateHtmlCustomScene,
  evaluateHtmlScenePointerClicks,
  prepareWorkScenes,
  renderFrameToHtml,
  type HtmlSceneContext,
} from '../src/index.js';
import { clip, theme, timelineFor, track, wide, workFor } from './fixtures.js';

const ctx: HtmlSceneContext = {
  clipId: 'demo',
  frameIndex: 0,
  localFrame: 0,
  totalFrames: 120,
  progress: 0,
  width: 1000,
  height: 500,
  durationSec: 4,
  fps: { numerator: 30, denominator: 1 },
  theme,
  props: { label: '保存' },
};

const path = `
  export function pointerPath() {
    return [
      { at: 0.5, x: 0.2, y: 0.8 },
      { at: 1, target: "save", click: true, ease: "linear" },
      { at: 2, target: "ok", ease: "linear" },
      { at: 3, target: "save", click: true },
    ];
  }
`;

const source = `${path}
  export function renderFrame({props}) {
    return {
      html: '<button data-lt-id="save">' + props.label + '</button><span data-lt-id="ok">确定</span>',
      css: "button{transition:all 2s;animation:pulse 1s;will-change:transform;color:red}",
      highlights: [
        { target:"save", kind:"glow", from:1, to:2 },
        { target:"ok", kind:"sweep", from:1, to:2 },
      ],
      elements: [{id:"box",box:{x:4,y:5,width:20,height:30},opaqueBackdrop:true},{id:"invalid"}],
    };
  }
`;

function at(timeSec: number, code = source) {
  return evaluateHtmlCustomScene(code, { ...ctx, timeSec }).svg;
}

describe('界面复刻 · 静态轨迹与交互', () => {
  it('只传静态输入，不调用渲染入口，排除非法步并按时间生成只读点击表', () => {
    const code = `
      export function renderFrame(){ throw new Error("不应调用") }
      export function pointerPath(ctx) {
        if (Object.keys(ctx).sort().join() !== "durationSec,height,props,width") throw new Error("泄露帧位置");
        return [
          null, {}, {at:3,target:"ok",click:true},
          {at:0.5,x:100/ctx.width,y:250/ctx.height,click:true}, {at:0,target:"first",click:true},
          {at:-1,x:0,y:0,click:true}, {at:0,x:2,y:0,click:true}, {at:1,x:0,y:NaN,click:true},
          {at:2,target:"bad id",click:true}, {at:2,target:"",click:true}, {at:1,target:42,click:true},
          {at:2,target:"ambiguous",x:0,y:0,click:true}, {at:1,target:"bad",click:1},
          {at:Infinity,target:"bad",click:true}, {at:ctx.durationSec,target:"late",click:true},
        ];
      }
    `;
    const clicks = evaluateHtmlScenePointerClicks(code, { ...ctx, durationSec: 4 });
    expect(clicks).toEqual([
      { at: 0, target: 'first', x: 0.5, y: 0.5 },
      { at: 0.5, x: 0.1, y: 0.5 },
      { at: 3, target: 'ok', x: 0.1, y: 0.5 },
    ]);
    expect(Object.isFrozen(clicks)).toBe(true);
    expect(clicks.every(Object.isFrozen)).toBe(true);
    expect(
      evaluateHtmlScenePointerClicks('export default () => ""', { ...ctx, durationSec: 4 }),
    ).toEqual([]);
  });

  it('重复抽帧和单独取点击表不会共享模块变量，目标访问器只读取一次', () => {
    const code = `
      let count = 0;
      export function pointerPath() {
        return [{ at: 0, get target() { return ++count === 1 ? "save" : "changed" }, click: true }];
      }
      export function renderFrame({ui}) {
        return '<b data-lt-id="save">' + ui.clicks[0].target + '</b>';
      }
    `;
    const first = at(0, code);
    expect(first).toContain('anchor(--lt-save center, 500px)');
    expect(evaluateHtmlScenePointerClicks(code, { ...ctx, durationSec: 4 })[0]?.target).toBe(
      'save',
    );
    expect(at(0, code)).toBe(first);
  });

  it.each([
    [0.999, 'false|undefined|-1.000|2'],
    [1, 'true|1|0.000|2'],
    [1.074, 'true|1|0.074|2'],
    [1.075, 'false|1|0.075|2'],
    [2.5, 'false|1|1.500|2'],
    [3.01, 'true|3|0.010|2'],
  ] as const)('时间 %s 秒按最近点击还原状态', (time, expected) => {
    const code =
      path +
      'export function renderFrame({ui}){return "<b>"+[ui.pressed("save"),String(ui.clickedAt("save")),ui.since("save").toFixed(3),ui.clicks.length].join("|")+"</b>";}';
    expect(at(time, code)).toContain('<b>' + expected + '</b>');
  });

  it('光标首步前隐藏，坐标和目标步按目的步缓动插值，目标缺席时回退', () => {
    expect(at(0.49)).not.toContain('data-lt-pointer');
    expect(at(0.5)).toContain('left:200px;top:400px');
    expect(at(0.625)).toContain(
      'left:calc(200px * (1 - 0.25) + anchor(--lt-save center, 200px) * 0.25)',
    );
    expect(at(1)).toContain('top:anchor(--lt-save center, 400px)');
    expect(at(1.5)).toContain(
      'left:calc(anchor(--lt-save center, 200px) * (1 - 0.5) + anchor(--lt-ok center, anchor(--lt-save center, 200px)) * 0.5)',
    );
    expect(at(2.25)).toContain(' * 0.0625)');
    expect(at(1.07)).toContain('data-lt-ripple');
    expect(at(1.07)).toContain('transform="scale(0.85)"');
    expect(at(1.5)).not.toContain('data-lt-ripple');
  });

  it('目标按下、松开与高亮阶段无挂钟依赖，支持按元素关闭按压反馈', () => {
    expect(at(1.04)).toContain(
      '[data-lt-id="save"]:not([data-lt-press="none"]){filter:brightness(',
    );
    expect(at(1.075)).not.toContain('brightness(');
    expect(at(1.1)).toContain('rgba(56,189,248,0.5');
    expect(at(1.5)).toContain('outline:3px solid rgba(56,189,248,1)');
    expect(at(1.5)).toContain('linear-gradient(to right,#facc1566 50%,transparent 0)');
    expect(at(2)).not.toContain('outline:');
    expect(at(2)).not.toContain('linear-gradient(');
  });
});

describe('界面复刻 · 纯帧求值', () => {
  it('通过 @scope 隔离作者样式，强制关闭自动过渡动画并保留内容框', () => {
    const result = evaluateHtmlCustomScene(source, ctx);
    expect(result.svg).toContain('@scope ([data-lt-scene="demo"])');
    expect(result.svg).toContain('color:red');
    expect(result.svg).toContain('[data-lt-id="save"]{anchor-name:--lt-save');
    expect(result.svg).toContain(
      'transition:none!important;animation:none!important;caret-color:transparent!important',
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.elements).toEqual([
      { id: 'box', box: { x: 4, y: 5, width: 20, height: 30 }, opaqueBackdrop: true },
    ]);
  });

  it('片段 ID 和交互目标不能逃出属性与样式表', () => {
    const bad = 'x"]{}</style><script>bad</script>';
    const code =
      'export function renderFrame({props}){return {html:"<b>安全</b>",highlights:[{target:props.bad,kind:"glow",from:0,to:1}]}}' +
      'export function pointerPath({props}){return [{at:0,target:props.bad,click:true}]}';
    const { svg } = evaluateHtmlCustomScene(code, { ...ctx, clipId: bad, props: { bad } });
    expect(svg).not.toContain('<script>');
    expect(svg.match(/<\/style>/g)).toHaveLength(1);
    expect(svg).not.toContain('data-lt-pointer');
    expect(svg).not.toContain('outline:');
  });

  it('镜头二维平移量化到 1/16 输出像素，缩放到 0.05%，最低 1 倍', () => {
    const code = 'export default ({props}) => ({html:"文字",camera:props})';
    const camera = (zoom: number) =>
      evaluateHtmlCustomScene(code, { ...ctx, props: { x: 0.32147, y: 0.61221, zoom } }).svg;
    const match = camera(3.00047).match(
      /transform:translate\(([-.\d]+)px,([-.\d]+)px\) scale\(([\d.]+)\)/,
    );
    expect(Number(match?.[3])).toBe(3.0005);
    expect(Number(match?.[1]) * 16).toBe(Math.round((0.5 - 0.32147 * 3.0005) * 1000 * 16));
    expect(Number(match?.[2]) * 16).toBe(Math.round((0.5 - 0.61221 * 3.0005) * 500 * 16));
    expect(camera(0.3)).toContain('scale(1)');
    expect(camera(3)).not.toMatch(/3d|perspective/i);
  });

  it('同帧乱序重复逐字节一致，帧时间、动效、属性与确定性随机序列可用', () => {
    const code =
      path +
      'export function renderFrame(ctx){return "<p>"+ctx.props.label+" "+ctx.motion.clamp(ctx.timeSec)+" "+ctx.rand.next()+"</p>"}';
    const frame = (localFrame: number) => evaluateHtmlCustomScene(code, { ...ctx, localFrame }).svg;
    const first = frame(15);
    expect(first).toContain('<p>保存 0.5 ');
    expect(frame(30)).toContain('<p>保存 1 ');
    expect(frame(15)).toBe(first);
    expect(() => at(0, 'export default () => ({svg:""})')).toThrow(/HTML/);
  });

  it.each(['export * from "bad"', 'export { renderFrame }\n from "bad"'])(
    '支持同一行的 from 字段仍拒绝模块转出 %s',
    (code) => {
      expect(() => compileCustomSceneModule(code, 'html')).toThrow(/转出/);
    },
  );

  it.each(['Math.random()', 'Date.now()', 'document.body'])(
    '拒绝 %s，轨迹和渲染共用词法沙箱',
    (bad) => {
      const code = 'export function pointerPath(){return [' + bad + ']} export default () => ""';
      expect(() => compileCustomSceneModule(code, 'html')).toThrow();
      expect(() => evaluateHtmlScenePointerClicks(code, { ...ctx, durationSec: 4 })).toThrow();
      expect(() => at(0, 'export default () => ' + bad)).toThrow();
    },
  );

  it('契约、准备、求帧与 SVG 合成贯通，保留宿主 foreignObject，过滤作者脚本，跳过 surface', async () => {
    expect(CustomSceneRuntimeSchema.parse('html')).toBe('html');
    const work = workFor(
      track(
        'main',
        clip(
          'html-1',
          {
            kind: 'custom_scene',
            runtime: 'html',
            path: 'scenes/ui.ts',
            props: { label: '提交' },
          },
          0,
          120001,
        ),
      ),
    );
    const prepared = await prepareWorkScenes(work, timelineFor(work));
    const sources = {
      'scenes/ui.ts': source.replace('props.label', 'props.label + "<script>bad</script>"'),
    };
    const frame = evalFrame(prepared, 30, wide, {}, sources);
    expect(frame.layers[0]?.surface).toBeUndefined();
    expect(frame.layers[0]?.elements[1]).toMatchObject({ id: 'box', opaqueBackdrop: true });
    const html = renderFrameToHtml(frame);
    expect(html).toContain('<foreignObject width="1920" height="1080">');
    expect(html).toContain('xmlns="http://www.w3.org/1999/xhtml"');
    expect(html).toContain('data-lt-scene="html-1"');
    expect(html).toContain('contain:strict;overflow:hidden');
    expect(html).toContain('>提交</button>');
    expect(html).not.toContain('<script');
    expect(html).toBe(renderFrameToHtml(evalFrame(prepared, 30, wide, {}, sources)));
    expect(html).not.toBe(renderFrameToHtml(evalFrame(prepared, 31, wide, {}, sources)));
  });
});

describe('离屏几何快照的纯帧求值', () => {
  const panel = {
    id: 'box',
    x: 200,
    y: 120,
    width: 400,
    height: 200,
    clips: [],
    scaleY: 1,
    clientTop: 0,
    clientHeight: 200,
    scrollHeight: 800,
    singleChild: true,
    ancestors: [],
  };
  const row = {
    ...panel,
    id: 'row',
    x: 220,
    y: 560,
    width: 200,
    height: 40,
    ancestors: ['box'],
    clips: [panel],
  };
  const layout = { nodes: [panel, row], overflow: [] };
  const code = `export function renderFrame({props}){
    return {html:'<div data-lt-id="box">试验</div>',camera:props}
  }`;
  it('坐标和目标镜头缺省或零倾角时，完整 SVG 与 36336cd2 的基线逐字节一致', async () => {
    const source = `export default ({props}) => ({html:'<b data-lt-id="box">文字</b>',camera:props})`;
    for (const [camera, hash] of [
      [
        { x: 0.32147, y: 0.61221, zoom: 3.00047 },
        'f45f74ae6426814455e7be36764e16f10eaf4d95abb8c8eb4cd408755de17594',
      ],
      [{ target: 'box' }, '699af5ba6d42875840bd7e0b8702b36dbfa8fb4755f7acf271f83f41ed926551'],
    ] as const) {
      const render = (props: Record<string, unknown>) =>
        evaluateHtmlCustomScene(source, { ...ctx, props }, 'target' in camera ? layout : undefined);
      const baseline = render(camera);
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(baseline.svg));
      expect(
        Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join(''),
      ).toBe(hash);
      expect(render({ ...camera, tilt: { pitch: 0, yaw: 0, roll: 0 } })).toEqual(baseline);
      expect(render({ ...camera, tilt: { yaw: Infinity, pitch: NaN } })).toEqual(baseline);
    }
  });

  it('倾角逐轴限幅，变焦只用 zoom，测量探针和目标缺失时仍是全景', () => {
    const tilt = { pitch: 45, yaw: -50, roll: Infinity };
    const props = { x: 0.4, y: 0.44, zoom: 2 };
    const flat = evaluateHtmlCustomScene(code, { ...ctx, props });
    const shot = evaluateHtmlCustomScene(code, { ...ctx, props: { ...props, tilt } });
    expect(shot.probe).toEqual(flat.probe);
    expect(shot.svg).toContain('width:1000px;height:500px;zoom:2;transform-origin:250px 125px');
    expect(shot.svg).toContain(
      'perspective(625px) rotateZ(0deg) rotateX(30deg) rotateY(-30deg) translate(-150px,-95px)',
    );
    expect(shot.svg).not.toContain('scale(');
    const target = { ...ctx, props: { target: 'box', tilt } };
    expect(evaluateHtmlCustomScene(code, target, layout).svg).toBe(shot.svg);
    expect(evaluateHtmlCustomScene(code, target, null).svg).toContain(
      'translate(0px,0px) scale(1)',
    );
    expect(evaluateHtmlCustomScene(code, { ...target, ignoreCamera: true }, layout).svg).toContain(
      'translate(0px,0px) scale(1)',
    );
  });

  it('滚动后对准锚点并保留高亮，镜头转动后按到达时的屏幕点反算光标', () => {
    const scroll = `export function pointerPath(){return [{at:1,target:'row'}]}
      export function renderFrame({ui,timeSec}){
        ui.scrollTo('box','row',{at:0,duration:1});
        return {html:'<div data-lt-id="box"><div><b data-lt-id="row">目标</b></div></div>',
          camera:timeSec===1?{target:'row',zoom:2,tilt:{pitch:8,yaw:-10}}:{x:.6,y:.4,zoom:2,tilt:{roll:12}},
          highlights:[{target:'row',kind:'glow',from:0,to:3}]};
      }`;
    const measured = { ...layout, arrivalNodes: layout.nodes };
    const click = evaluateHtmlCustomScene(scroll, { ...ctx, timeSec: 1 }, measured);
    expect(click.svg).toContain('top:-360px!important');
    expect(click.svg).toContain('rotateY(-10deg) translate(-70px,-95px)');
    expect(click.svg).toContain('anchor(--lt-row center');
    expect(click.svg).toContain('outline:3px solid');
    const after = evaluateHtmlCustomScene(scroll, { ...ctx, timeSec: 2 }, measured);
    expect(after.svg).toContain('left:600px;top:200px');
  });

  it('按盒子算中心和比例，明示倍率保留量化，缩放上限为三倍', () => {
    const camera = (props: Record<string, unknown>) =>
      evaluateHtmlCustomScene(code, { ...ctx, props }, layout).svg;
    expect(camera({ target: 'box' })).toContain('translate(-300px,-190px) scale(2)');
    expect(camera({ target: 'box', padding: 0.2 })).toContain('translate(-100px,-80px) scale(1.5)');
    expect(camera({ target: 'box', zoom: 1.6001 })).toContain(
      'translate(-140px,-102px) scale(1.6)',
    );
    expect(camera({ target: 'box', zoom: 9 })).toContain('scale(3)');
  });

  it.each(['gone', 'row'])('目标 %s 不存在或被容器完全裁去时回到全景，指出时刻和元素', (target) => {
    const result = evaluateHtmlCustomScene(
      code,
      { ...ctx, props: { target, zoom: 2 }, localFrame: 15 },
      layout,
    );
    expect(result.svg).toContain('translate(0px,0px) scale(1)');
    expect(result.diagnostics).toContainEqual({
      code: 'camera_target',
      message: expect.stringMatching(new RegExp('0.5 秒.*' + target)),
    });
    expect(result.issues[0]?.elementIds).toEqual([target]);
  });

  it('按片段时间滚向目标，先后乱序和重复求值对偏移、镜头和光标没有影响', () => {
    const scroll = `export function renderFrame({ui,props}){
      const offset=ui.scrollTo('box','row',{at:1,duration:2,align:props.align});
      return {html:'<div data-lt-id="box"><div><b data-lt-id="row">'+offset+'</b></div></div>',camera:{target:'row',zoom:2}};
    }
    export function pointerPath(){return [{at:3,target:'row',click:true}]}`;
    const frame = (timeSec: number, align = 'center') =>
      evaluateHtmlCustomScene(scroll, { ...ctx, timeSec, props: { align } }, layout).svg;
    const click = frame(3);
    expect(click).toContain('top:-360px!important');
    expect(click).toContain('translate(-140px,-190px) scale(2)');
    expect(click).toContain('anchor(--lt-row center');
    expect(frame(2)).toContain('>180</b>');
    expect(frame(1.5)).toContain('>22.5</b>');
    expect(frame(0)).toContain('>0</b>');
    expect(frame(3, 'start')).toContain('>440</b>');
    expect(frame(3, 'end')).toContain('>280</b>');
    expect(frame(3)).toBe(click);
  });

  it('乱序跳到点击之后，移动离场的按钮不会带走触点，镜头变化也保持按下的屏幕位置', () => {
    const moving = `export function pointerPath(){return [{at:.85,target:"add",click:true}]}
      export function renderFrame({timeSec,localFrame,ui}){
        return {html:'<b data-lt-id="add" style="left:'+timeSec*100+'px">'+localFrame+'|'+ui.since('add')+'</b>',
          camera:{x:.5,y:.5,zoom:timeSec>.9?2:1},pointerStyle:'touch'}
      }`;
    const shot = { ...ctx, timeSec: 2, localFrame: 60, frameIndex: 70 };
    const arrivalNodes = [{ ...panel, id: 'add', x: 85 }];
    const moved = { nodes: [{ ...panel, id: 'add', x: 1300 }], overflow: [], arrivalNodes };
    // 原屏幕点 (285,220) 经当前镜头逆变换，位于局部 (392.5,235)。
    expect(evaluateHtmlCustomScene(moving, shot, moved).svg).toContain('left:392.5px;top:235px');
    const probe = evaluateHtmlCustomScene(moving, shot).probe;
    expect(probe?.arrival?.svg).toContain('left:85px');
    expect(probe?.arrival?.svg).toContain('>25|0</b>');
    expect(probe?.svg).toContain('left:200px');
    expect(evaluateHtmlCustomScene(moving, { ...shot, timeSec: 0.9 }, moved).svg).toContain(
      'left:285px;top:220px',
    );
  });

  it('出发点固定，移向动画中的下一目标时用实时锚点，抵达瞬间对准其中心', () => {
    const moving =
      path +
      `export function renderFrame({timeSec}){
      return '<b data-lt-id="save">保存</b><b data-lt-id="ok" style="left:'+timeSec*200+'px">好</b>'
    }`;
    const arrivalNodes = [{ ...panel, id: 'save' }];
    const frame = (timeSec: number) =>
      evaluateHtmlCustomScene(
        moving,
        { ...ctx, timeSec },
        {
          nodes: [
            { ...panel, id: 'save', x: 900 },
            { ...panel, id: 'ok', x: timeSec * 200 },
          ],
          overflow: [],
          arrivalNodes,
        },
      ).svg;
    expect(frame(1.5)).toContain(
      'left:calc(400px * (1 - 0.5) + anchor(--lt-ok center, 400px) * 0.5)',
    );
    expect(frame(2)).toContain('left:anchor(--lt-ok center');
    expect(frame(2)).toContain('left:400px');
  });

  it('到达时没有目标的航点保留回退位置，同名元素随后出现也不追踪', () => {
    const late = `export function pointerPath(){return [{at:0,x:.1,y:.2},{at:1,target:'late'}]}
      export function renderFrame({timeSec}){return timeSec>1?'<b data-lt-id="late">迟到</b>':''}`;
    const result = evaluateHtmlCustomScene(
      late,
      { ...ctx, timeSec: 2 },
      {
        nodes: [{ ...panel, id: 'late' }],
        overflow: [],
        arrivalNodes: [],
      },
    );
    expect(result.svg).toContain('left:100px;top:100px');
  });

  it('忽略目标镜头只影响这次取景，仍按到达时刻的滚动定位', () => {
    const scroll = `export function pointerPath(){return [{at:2,target:'row'}]}
      export function renderFrame({ui}){
        ui.scrollTo('box','row',{at:1,duration:1});
        return {html:'<div data-lt-id="box"><div><b data-lt-id="row">完成</b></div></div>',camera:{target:'row',zoom:2}};
      }`;
    const shot = { ...ctx, timeSec: 2.5 };
    const measured = { ...layout, arrivalNodes: layout.nodes };
    const full = evaluateHtmlCustomScene(scroll, { ...shot, ignoreCamera: true }, measured).svg;
    expect(full).toContain('translate(0px,0px) scale(1)');
    expect(full).toContain('top:-360px!important');
    expect(full).toContain('left:320px;top:220px');
    expect(evaluateHtmlCustomScene(scroll, shot, measured).svg).toContain(
      'translate(-140px,-190px) scale(2)',
    );
  });

  it('失败快照保留全景和提示，未测量时光标与变焦不影响探测内容', () => {
    const code =
      path +
      `export function renderFrame({timeSec}){return {html:'<b data-lt-id="save">保存</b>',camera:{target:"save",zoom:timeSec+1}}}`;
    const initial = evaluateHtmlCustomScene(code, ctx);
    expect(initial.probe?.required).toBe(true);
    expect(evaluateHtmlCustomScene(code, { ...ctx, timeSec: 1 }).probe).toEqual(initial.probe);
    const failed = evaluateHtmlCustomScene(code, { ...ctx, timeSec: 1 }, null);
    expect(failed.svg).toContain('translate(0px,0px) scale(1)');
    expect(failed.issues[0]?.message).toContain('界面测量不可用');
    expect(evaluateHtmlCustomScene(source, ctx).probe?.required).toBe(false);
  });
});

it('二次构图检查不再追加界面截字，排版元数据不改变渲染命名空间', async () => {
  const work = workFor(
    track(
      'main',
      clip(
        'ui',
        {
          kind: 'custom_scene',
          runtime: 'html',
          path: 'scenes/ui.ts',
          props: {},
        },
        0,
        120000,
      ),
    ),
  );
  const prepared = await prepareWorkScenes(work, timelineFor(work));
  const frame = evalFrame(prepared, 0, wide, {}, { 'scenes/ui.ts': source });
  const layer = frame.layers[0];
  if (!layer?.htmlProbe) throw new Error('缺少界面');
  const html = renderFrameToHtml(frame);
  delete layer.htmlProbe;
  layer.htmlIssues = [{ kind: 'text_truncated', message: '片段 0 秒，超宽', elementIds: ['save'] }];
  expect(inspectFrameLayout(frame)).toEqual(layer.htmlIssues);
  expect(
    inspectFrameLayout(frame, { clips: new Map(), shots: new Map(), compositionOnly: true }),
  ).toEqual([]);
  expect(renderFrameToHtml(frame)).toBe(html);
});

it('HTML 纸卡与景深样式无误报，坐标运镜不请求 DOM 测量', () => {
  const css =
    '.card{filter:blur(2px);box-shadow:0 8px 16px #0004;border-radius:18px;background:linear-gradient(15deg,white,ivory),radial-gradient(circle,white,transparent);transform:rotate(-5deg);clip-path:inset(0 round 12px);backdrop-filter:blur(3px)}';
  const code = `export function renderFrame({motion,timeSec}){
    const {cameraSequence, springPop, spotlightDim, stagger} = motion;
    return {
      html:'<article class="card" style="opacity:'+spotlightDim(timeSec,0,2)+';transform:scale('+springPop(timeSec,0)+')">'+stagger(1,timeSec,0,0.25,0.5)+'</article>',
      css:'${css}',
      camera:cameraSequence(timeSec,[{at:0},{at:1,x:0.25,zoom:3}])
    }
  }`;
  const result = evaluateHtmlCustomScene(code, { ...ctx, timeSec: 0.5 });
  expect(result.probe?.required).toBe(false);
  expect(result.svg).toContain('translate(-250px,-250px) scale(2)');
  expect(result.svg).toContain(css);
  expect(result.svg).toContain('opacity:0.22');
  expect(result.svg).toContain('>0.875</article>');
  expect(result.diagnostics).toEqual([]);
});

it('完整保留现代 3D 样式与自定义结构，同时移除 script 并由宿主强制关闭自动 transition/animation', () => {
  const result = evaluateHtmlCustomScene(
    `export default () => ({
    html:'<script>noop()</script><div class="card">正文</div>',
    css:'.card { transform: perspective(800px) rotateX(8deg); filter: blur(3px); }'
  })`,
    ctx,
  );
  expect(result.svg).toContain('perspective(800px) rotateX(8deg)');
  expect(result.svg).toContain('filter: blur(3px)');
  expect(result.svg).toContain('transition:none!important;animation:none!important');
  expect(result.svg).not.toContain('<script');
  expect(result.diagnostics).toEqual([]);
});

it('竖屏 9:16 默认渲染移动端触控光圈指针，横屏默认鼠标指针且支持 pointerStyle 显式切换', () => {
  const baseCode = `export function pointerPath(){return [{at:0,x:0.5,y:0.5},{at:0.4,x:0.5,y:0.5,click:true}]}
    export function renderFrame(ctx){return {html:'<div class="box">开关</div>',...(ctx.props.style?{pointerStyle:ctx.props.style}:{})}}`;
  const portrait = evaluateHtmlCustomScene(baseCode, {
    ...ctx,
    width: 1080,
    height: 1920,
    timeSec: 0.45,
  });
  expect(portrait.svg).toContain('data-lt-pointer="touch"');
  expect(portrait.svg).toContain('data-lt-ripple=""');
  expect(portrait.svg).not.toContain('M0 0L2 25');

  const landscape = evaluateHtmlCustomScene(baseCode, {
    ...ctx,
    width: 1920,
    height: 1080,
    timeSec: 0.45,
  });
  expect(landscape.svg).toContain('data-lt-pointer=""');
  expect(landscape.svg).toContain('M0 0L2 25');

  const forcedTouch = evaluateHtmlCustomScene(baseCode, {
    ...ctx,
    width: 1920,
    height: 1080,
    timeSec: 0.45,
    props: { style: 'touch' },
  });
  expect(forcedTouch.svg).toContain('data-lt-pointer="touch"');
});

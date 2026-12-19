import { expect, it } from 'vitest';
import { HtmlLayoutSchema, LayoutIssueSchema, type HtmlLayout } from '@linetest/contracts';
import {
  bindHtmlLayouts,
  evalFrame,
  evaluateHtmlCustomScene,
  inspectFrameLayout,
  normalizeCustomSceneHtml,
  prepareWorkScenes,
  type HtmlSceneContext,
} from '../src/index.js';
import { sceneTextSnippets } from '../src/html-replica/html-sanitizer.js';
import { clip, tall, theme, timelineFor, track, wide, workFor } from './fixtures.js';

const path = 'scenes/foot.ts';
const main = track(
  'main',
  clip('foot', { kind: 'custom_scene', runtime: 'html', path, props: {} }),
);
const html = '<div class="footer-note">文档里的「实体」</div>';
const source = `export default () => '${html}'`;
const line = {
  x: 420,
  y: 420,
  width: 140,
  height: 26,
  selector: 'div.footer-note',
  textIndex: 0,
  ancestors: [],
  clips: [],
};
const ctx: HtmlSceneContext = {
  clipId: 'foot',
  frameIndex: 15,
  localFrame: 15,
  totalFrames: 60,
  progress: 15 / 59,
  width: 1000,
  height: 500,
  fps: { numerator: 30, denominator: 1 },
  theme,
  props: {},
  subtitleBands: [{ x: 400, y: 420, width: 200, height: 40 }],
};
const layout: HtmlLayout = { nodes: [], overflow: [], textBoxes: [line] };

it('转场延续 HTML 动画并保持内嵌视频末帧，测量和字幕遮挡仍按当前输出帧检查', async () => {
  const scene = (id: string, start: number) =>
    clip(id, { kind: 'custom_scene', runtime: 'html', path, props: {} }, start, start + 60000);
  const speech = clip('speech', { kind: 'narration', text: '旁白', words: [] }, 60000, 120000);
  const work = workFor(track('main', scene('a', 0), scene('b', 60000)), track('voice', speech));
  work.transitions = [
    { id: 'ab', fromClipId: 'a', toClipId: 'b', kind: 'fade', durationTicks: 24000 },
  ];
  const prepared = await prepareWorkScenes(work, timelineFor(work));
  const sources = {
    [path]: `export default (ctx) => '<div class="footer-note">' + ctx.frameIndex + '/' + ctx.localFrame + '</div><video src="lt-asset://video"></video>'`,
  };
  const last = evalFrame(prepared, 29, wide, {}, sources).layers[0];
  const mid = evalFrame(prepared, 36, wide, {}, sources);
  const [from, to, voice] = mid.layers;
  if (!last || !from || !to) throw Error('缺少转场图层');
  expect(from.htmlProbe?.svg).toContain('36/36');
  expect(from.inlineMedia).toStrictEqual(last.inlineMedia);
  expect(from.inlineMedia).toMatchObject([{ sourceTick: 58000, sourceFrame: 29 }]);
  expect(to.inlineMedia).toMatchObject([{ sourceTick: 12000, sourceFrame: 6 }]);
  expect(to.htmlProbe?.svg).toContain('36/6');
  expect(last.htmlProbe?.required).toBe(false);
  expect(from.htmlProbe?.required).toBe(true);
  const band = voice?.elements[0]?.box;
  if (!band) throw Error('缺少字幕');
  const snapshot = { ...layout, textBoxes: [{ ...line, x: band.x + 5, y: band.y + 5 }] };
  const bound = bindHtmlLayouts(prepared, 36, [['a', snapshot]]);
  expect(evalFrame(bound, 36, wide, {}, sources).layers[0]?.htmlIssues?.[0]?.kind).toBe(
    'text_occluded',
  );
});

it('净化稿按实际文字节点计数，保留空白、SVG 与转义边界，剔除注释并合并相邻文字', () => {
  const raw = `  <div title='2 > 1'>甲<!-- 忽略 -->乙<span>  <span>&lt;&gt;&amp;&amp;lt;</span>丙</span></div>
  <svg><title>图题</title><path d="M0 0"/><text>名称<tspan>值</tspan>尾</text></svg>
  <pre>\r\n<span>首行</span></pre><textarea>甲<b>乙</b>丙</textarea><br/>脚注`;
  const clean = normalizeCustomSceneHtml(raw).html;
  expect(sceneTextSnippets(clean)).toEqual([
    '',
    '甲乙',
    '',
    '<>&&lt;',
    '丙',
    '',
    '图题',
    '名称',
    '值',
    '尾',
    '',
    '首行',
    '甲<b>乙</b>丙',
    '脚注',
  ]);
  expect(sceneTextSnippets('<div title="a > b"><span title=\'x > y\'>甲</span>乙</div>')).toEqual([
    '甲',
    '乙',
  ]);
});

it('同一行只报一次最深交集，诊断含原文、选择器、时间和上移建议，测量契约拒收正文', () => {
  const result = evaluateHtmlCustomScene(source, ctx, {
    ...layout,
    textBoxes: [{ ...line, y: 400 }, line],
  });
  expect(result.diagnostics).toEqual([
    {
      code: 'text_occluded',
      message:
        '片段 0.5 秒，「div.footer-note」 “文档里的「实体」” 与底部字幕区重叠 26px，请将底部文字上移至画布底部安全线上方',
    },
  ]);
  expect(LayoutIssueSchema.parse(result.issues[0])).toMatchObject({
    kind: 'text_occluded',
    elementIds: ['div.footer-note'],
    message: result.diagnostics[0]?.message,
  });
  expect(HtmlLayoutSchema.parse(layout)).toEqual(layout);
  expect(
    HtmlLayoutSchema.safeParse({ ...layout, textBoxes: [{ ...line, text: '原文' }] }).success,
  ).toBe(false);
});

it('不把镜头外、已裁切、胶囊两侧或只擦边的字当成遮挡，审计不改变画面', () => {
  const code = `export default (ctx) => {
    if ('subtitleBands' in ctx || 'origin' in ctx) throw Error('泄露宿主审计参数');
    return '${html}';
  }`;
  const noSubtitle = evaluateHtmlCustomScene(code, { ...ctx, subtitleBands: [] }, layout);
  expect(noSubtitle.issues).toEqual([]);
  expect(noSubtitle.svg).toBe(evaluateHtmlCustomScene(code, ctx, layout).svg);
  const textBoxes = [
    { ...line, y: 380 },
    { ...line, y: 398 },
    { ...line, x: 592 },
    { ...line, clips: [{ x: 400, y: 300, width: 200, height: 120 }] },
  ];
  expect(evaluateHtmlCustomScene(code, ctx, { ...layout, textBoxes }).issues).toEqual([]);
});

it('应用片段原点及镜头的位移和缩放后再检查字幕区', () => {
  const input = { ...ctx, origin: { x: 300, y: 200 } };
  const code = `export default () => ({html:'${html}',camera:{x:0.5,y:0.5,zoom:2}})`;
  const measured = { ...layout, textBoxes: [{ ...line, x: 320, y: 235, height: 13 }] };
  expect(evaluateHtmlCustomScene(source, input, measured).issues).toEqual([]);
  expect(evaluateHtmlCustomScene(code, input, measured).diagnostics[0]?.message).toContain(
    '重叠 26px',
  );
});

it.each([wide, tall])(
  '按 $aspectRatio 当前帧的真实胶囊位置审计，半开区间外与透明字幕不触发',
  async (view) => {
    const speech = clip('speech', { kind: 'narration', text: '旁白', words: [] }, 60000, 120000);
    const work = workFor(main, track('voice', speech));
    const prepared = await prepareWorkScenes(
      { ...work, visualTheme: { ...theme, subtitleStyle: 'pill' } },
      timelineFor(work),
    );
    const sources = { [path]: source };
    const initial = evalFrame(prepared, 30, view, {}, sources);
    const band = initial.layers.find((l) => l.trackKind === 'voice')?.elements[0]?.box;
    if (!band) throw Error('缺少字幕');
    expect(band.y + band.height).toBeCloseTo(view.aspectRatio === '16:9' ? 1026 : 1536);
    expect(initial.layers[0]?.htmlProbe?.required).toBe(true);
    const snapshot = { ...layout, textBoxes: [{ ...line, x: band.x + 5, y: band.y + 5 }] };
    for (const frame of [29, 30, 59, 60, 30]) {
      const bound = bindHtmlLayouts(prepared, frame, [['foot', snapshot]]);
      const issues = inspectFrameLayout(evalFrame(bound, frame, view, {}, sources));
      expect(issues.filter((i) => i.kind === 'text_occluded')).toHaveLength(
        frame >= 30 && frame < 60 ? 1 : 0,
      );
      const overlay = evalFrame(
        bound,
        frame,
        { ...view, overlayClipIds: new Set(['foot']) },
        {},
        sources,
      );
      expect(overlay.layers[0]?.htmlIssues).toBeUndefined();
    }
    speech.transform = {
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      opacity: 0,
      rotationDegrees: 0,
      fit: 'contain',
      blendMode: 'normal',
    };
    const hidden = workFor(main, track('voice', speech));
    const silent = await prepareWorkScenes(hidden, timelineFor(hidden));
    expect(evalFrame(silent, 30, view, {}, sources).layers[0]?.htmlProbe?.required).toBe(false);
  },
);

it('字幕轨在首个节点前不占位，空白旁白不生成胶囊，第二层字幕按叠放偏移审计', async () => {
  const cue = clip('cue', { kind: 'primitive_scene', objects: [], actions: [] }, 0, 240000, {
    cues: [{ id: 'start', label: '节点', atTick: 60000 }],
  });
  const blank = clip('blank', { kind: 'narration', text: '', words: [] }, 0, 120000);
  const voice = clip(
    'voice',
    { kind: 'narration', text: '主行', secondaryText: '副行', words: [] },
    120000,
  );
  const work = workFor(main, track('cue', cue), track('voice', blank, voice));
  const prepared = await prepareWorkScenes(work, timelineFor(work));
  const sources = { [path]: source };
  const frame = evalFrame(prepared, 60, wide, {}, sources);
  const band = frame.layers.find((l) => l.trackKind === 'voice')?.elements[0]?.box;
  if (!band) throw Error('缺少字幕');
  const snapshot = { ...layout, textBoxes: [{ ...line, x: band.x, y: band.y + 5 }] };
  expect(evalFrame(prepared, 29, wide, {}, sources).layers[0]?.htmlProbe?.required).toBe(false);
  expect(evalFrame(prepared, 30, wide, {}, sources).layers[0]?.htmlProbe?.required).toBe(true);
  const ready = bindHtmlLayouts(prepared, 60, [['foot', snapshot]]);
  expect(evalFrame(ready, 60, wide, {}, sources).layers[0]?.htmlIssues?.[0]?.kind).toBe(
    'text_occluded',
  );
});

it('透明空帧不提示残留文字，滚动行只在进入裁切口之后参与字幕审计', () => {
  const empty = `export default () => ({html:'${html}',opaqueBackdrop:false,elements:[]})`;
  expect(evaluateHtmlCustomScene(empty, ctx, layout).issues).toEqual([]);
  const panel = {
    id: 'panel',
    x: 400,
    y: 400,
    width: 200,
    height: 80,
    ancestors: [],
    clips: [],
    scaleY: 1,
    clientTop: 0,
    clientHeight: 80,
    scrollHeight: 500,
    singleChild: true,
  };
  const clips = [{ x: 400, y: 400, width: 200, height: 80 }];
  const row = { ...panel, id: 'row', ancestors: ['panel'], clips, y: 600, height: 40 };
  const measured = {
    nodes: [panel, row],
    overflow: [],
    textBoxes: [
      {
        ...line,
        y: 600,
        ancestors: ['panel'],
        clips,
      },
    ],
  };
  const code = `export default ({ui}) => {
    ui.scrollTo('panel','row',{at:1,duration:0});
    return '<div data-lt-id="panel"><div data-lt-id="row">${html}</div></div>';
  }`;
  expect(evaluateHtmlCustomScene(code, ctx, measured).diagnostics).toEqual([]);
  const result = evaluateHtmlCustomScene(code, { ...ctx, timeSec: 1 }, measured);
  expect(result.diagnostics[0]?.message).toContain('重叠 26px');
});

it('无字幕时也能检出被非祖先卡片遮挡的文字，并跳过画外节点', () => {
  const noSub = { ...ctx, subtitleBands: [] };
  const cards = '<div class="a">预算超支</div><div class="b">画外说明</div>';
  const measured = {
    nodes: [],
    overflow: [],
    textBoxes: [
      { ...line, selector: 'div.a', textIndex: 0, y: 400, coveredBy: 'div.node.final' },
      { ...line, selector: 'div.a', textIndex: 0, y: 432, coveredBy: 'div.node.final' },
      { ...line, selector: 'div.b', textIndex: 1, x: 2400, y: 400, coveredBy: 'div.node.final' },
    ],
  };
  const result = evaluateHtmlCustomScene(
    `export default () => ${JSON.stringify(cards)}`,
    noSub,
    measured,
  );
  expect(result.diagnostics).toEqual([
    {
      code: 'text_occluded',
      message: expect.stringMatching(/div\.a.*“预算超支”.*被「div\.node\.final」遮挡/u),
    },
  ]);
  expect(result.issues).toEqual([
    expect.objectContaining({ kind: 'text_occluded', elementIds: ['div.a'] }),
  ]);
});

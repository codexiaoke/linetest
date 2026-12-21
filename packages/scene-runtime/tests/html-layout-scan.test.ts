import { expect, it } from 'vitest';
import { HtmlLayoutSchema, type HtmlLayout } from '@linetest/contracts';
import { evaluateHtmlCustomScene } from '../src/index.js';
import { theme } from './fixtures.js';

const box = { x: 50, y: 20, width: 100, height: 24, ancestors: [], clips: [] };
const node = {
  ...box,
  id: 'send',
  singleChild: false,
  scaleY: 1,
  clientTop: 0,
  clientHeight: 24,
  scrollHeight: 24,
};
const line = { ...box, selector: 'span', textIndex: 0, lineage: [1] };
const second = { ...line, textIndex: 1, lineage: [2] };
const scan = { moved: [], edited: [] };
function evaluate(code: string, layout: HtmlLayout, frame = 15) {
  return evaluateHtmlCustomScene(
    code,
    {
      clipId: 'scene',
      frameIndex: frame,
      localFrame: frame,
      totalFrames: 120,
      progress: frame / 119,
      width: 1000,
      height: 500,
      fps: { numerator: 30, denominator: 1 },
      theme,
      props: {},
    },
    HtmlLayoutSchema.parse(layout),
  ).issues;
}

it('清空时按两段实际可见的较小行框计算叠印，节点不依赖 data-lt-id', () => {
  const code = `export default ()=>'<div><div>请输入文本</div><span>请问</span></div>'`;
  const textBoxes = [
    { ...line, opacity: 0.3 },
    { ...second, width: 36, opacity: 0.25 },
  ];
  expect(evaluate(code, { nodes: [], overflow: [], textBoxes })).toEqual([
    {
      kind: 'text_overlap',
      elementIds: ['span@1', 'span@2'],
      message:
        '片段 0.5 秒，“请输入文本”和“请问”同时可见并叠在一起。同一个位置换内容时，先让旧内容完全消失，再让新内容出现；两段本来就要同时出现的话，把位置错开。',
    },
  ]);
  for (const other of [
    { opacity: 0 },
    { opacity: 0.15 },
    { x: 130 },
    { lineage: [1, 2] },
    { textIndex: 0 },
    { clips: [{ x: 300, y: 0, width: 100, height: 200 }] },
  ])
    expect(
      evaluate(code, { nodes: [], overflow: [], textBoxes: [line, { ...second, ...other }] }),
    ).toEqual([]);
});

it('片段标题长出时压到时间尺刻度，同一段多行只报告一对', () => {
  const code = `export default ()=>'<span>00:02</span><div>潮起</div>'`;
  const tick = { ...line, owner: 'tick' };
  const title = { ...second, width: 30, y: 34, opacity: 0.3, owner: 'cut' };
  const issues = evaluate(code, {
    nodes: [],
    overflow: [],
    textBoxes: [tick, title, { ...title, y: 36 }],
  });
  expect(issues).toMatchObject([{ kind: 'text_overlap', elementIds: ['tick', 'cut'] }]);
  expect(issues[0]?.message).toContain('“00:02”和“潮起”');
});

it('气泡完全飞出裁切口仍报移动出画，推镜裁到静态背景只在单帧提醒', () => {
  const code = `export default ()=>({html:'<div data-lt-id="request">问题</div>',camera:{zoom:2,x:.5,y:.5}})`;
  const layout = {
    overflow: [],
    nodes: [
      { ...node, id: 'request', y: -40, clips: [{ x: 0, y: 0, width: 1000, height: 500 }] },
      { ...node, id: 'bg' },
    ],
  };
  const issues = evaluate(code, { ...layout, scan: { ...scan, moved: ['request'] } });
  expect(issues).toMatchObject([{ kind: 'outside_safe_area', elementIds: ['request'] }]);
  expect(issues[0]?.message).toContain('正在移动的「request」');
  expect(evaluate(code, layout)).toMatchObject([{ kind: 'outside_safe_area', elementIds: ['bg'] }]);
});

it.each(['touch', 'cursor'])('目标未出现时 %s 随坐标起点出画，锚点出现后回到画面', (style) => {
  const code = `export function pointerPath(){return [{at:.2,x:.5,y:.1},{at:1,target:'voice',ease:'linear'}]}
    export default ()=>({html:'<span>喇叭</span>',camera:{zoom:2,x:.5,y:.5},pointerStyle:'${style}'})`;
  const layout = { overflow: [], nodes: [], scan };
  expect(evaluate(code, layout, 0)).toEqual([]);
  expect(evaluate(code, layout, 28)).toMatchObject([
    { kind: 'pointer_offscreen', elementIds: ['pointer'] },
  ]);
  expect(
    evaluate(code, { ...layout, nodes: [{ ...node, id: 'voice', x: 500, y: 250 }] }, 29),
  ).toEqual([]);
});

it('最近点击按片段时钟保留 1.5 秒，未操作的画外背景不跟随', () => {
  const code = `export function pointerPath(){return [{at:0,target:'send',click:true},{at:.1,x:.5,y:.5}]}
    export default ()=>'<button>发送</button>'`;
  const layout = {
    overflow: [],
    nodes: [
      { ...node, x: -1 },
      { ...node, id: 'bg', x: -1 },
    ],
    scan,
  };
  expect(evaluate(code, layout, 45)).toMatchObject([
    {
      kind: 'outside_safe_area',
      elementIds: ['send'],
      message: expect.stringContaining('刚被操作的「send」'),
    },
  ]);
  expect(evaluate(code, layout, 46)).toEqual([]);
});

it('倾斜推镜时只比较画内的实际行框，长行的外接框相交不算叠印', () => {
  const code = `export default ()=>({
    html:'<span>第一行很长的文字</span><span>相邻的另一行文字</span>',
    camera:{zoom:2,x:.5,y:.5,tilt:{pitch:4,yaw:-6,roll:-4}}
  })`;
  const pair = (y: number, firstY = 120) =>
    evaluate(code, {
      nodes: [],
      overflow: [],
      textBoxes: [
        { ...line, x: 300, y: firstY, width: 400 },
        { ...second, x: 300, y, width: 400 },
      ],
    });
  expect(pair(150)).toEqual([]);
  // 第一行完全出画，局部行框相交也不算。只余下沿时，重叠占比按可见部分计算。
  expect(pair(78, 60)).toEqual([]);
  expect(pair(140)).toMatchObject([{ kind: 'text_overlap' }]);
  expect(pair(130)).toMatchObject([{ kind: 'text_overlap', elementIds: ['span@1', 'span@2'] }]);
});

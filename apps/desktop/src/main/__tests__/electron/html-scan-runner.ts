import assert from 'node:assert/strict';
import { app } from 'electron';
import { VideoToolSchemas } from '@linetest/contracts';
import { OffscreenFrameInspector } from '../../domains/export/index.js';
import { callDirector, withMediaWork } from '../fixtures/media-fixtures.js';

// 旧字与占位字分属兄弟；时间尺下方的标题按左边缘缩放。光标目标在第六帧才成为锚点。
const code = `
export function pointerPath(){return [{at:0,x:.5,y:.1},{at:.3,target:'voice',ease:'linear'}]}
export function renderFrame({localFrame:f}) {
  return {camera:{zoom:2,x:.5,y:.5},
    css:'main{overflow:hidden;width:100%;height:100%} main>*{position:absolute;left:600px;font:32px/40px sans-serif} .row{top:410px}',
    html:'<main>'+
    '<div data-lt-id="background" style="top:10px">导航</div>'+
    '<div data-lt-id="request" style="top:'+(300-80*f)+'px">新消息</div>'+
    '<input data-lt-id="edit" style="top:1000px" value="'+(f>2?'y':'x')+'"/>'+
    '<div class="row" data-lt-id="placeholder">请输入文本</div>'+
    '<div class="row" style="opacity:'+(f===2||f===3?.5:0)+'"><span style="opacity:.5" data-lt-id="old">请问</span></div>'+
    '<div class="row" style="opacity:.2"><span style="opacity:.5">淡字</span></div>'+
    '<div style="top:500px" data-lt-id="tick">00:02</div>'+
    '<div style="top:510px;opacity:.4;transform:scaleX(.6);transform-origin:left" data-lt-id="cut">潮起</div>'+
    '<div style="top:650px">小标题</div>'+
    '<svg width="260" height="50" style="top:650px;pointer-events:none"><path d="M0 20H190" stroke="blue" stroke-width="10"/></svg>'+
    (f>=6?'<b data-lt-id="voice" style="left:1000px;top:550px">喇叭</b>':'')+'</main>'};
}`;

app.setPath('userData', process.cwd());
app.on('window-all-closed', () => {});
app
  .whenReady()
  .then(() =>
    withMediaWork(
      async (host) => {
        const proposal = VideoToolSchemas.write_scene.output.parse(
          await callDirector(host, 'write_scene', {
            runtime: 'html',
            code,
            durationSec: 1,
            summary: '扫描复刻界面',
            clickSound: false,
          }),
        );
        const preview = async (input: Record<string, unknown>) =>
          VideoToolSchemas.preview_canvas.output.parse(
            await callDirector(host, 'preview_canvas', { cardId: proposal.card.cardId, ...input }),
          );
        const single = await preview({ atSec: [0.1] });
        assert('frames' in single);
        const issues = single.frames[0]?.issues ?? [];
        assert(issues.some((i) => i.kind === 'pointer_offscreen'));
        assert(issues.some((i) => i.kind === 'text_overlap' && i.message.includes('请问')));
        assert(issues.some((i) => i.kind === 'text_occluded' && i.message.includes('小标题')));
        const result = await preview({ motionCheck: true, rangeSec: [0, 0.4] });
        assert('motion' in result);
        const intervals = result.motion.layoutIssues;
        assert(intervals, JSON.stringify(result));
        const find = (id: string) => intervals.find((i) => i.elementIds.includes(id));
        assert(!find('background'));
        assert.equal(find('request')?.fromSec, 1 / 30);
        assert.equal(find('request')?.toSec, 11 / 30);
        assert.match(find('request')?.message ?? '', /正在移动/);
        assert.match(find('edit')?.message ?? '', /刚被操作/);
        assert.equal(find('edit')?.fromSec, 3 / 30);
        assert.equal(find('pointer')?.toSec, 5 / 30);
        const late = await preview({ motionCheck: true, rangeSec: [0.3, 0.4] });
        assert('motion' in late);
        const recent = late.motion.layoutIssues?.find((i) => i.elementIds.includes('edit'));
        assert.equal(recent?.fromSec, 0.3);
        assert(!late.motion.layoutIssues?.some((i) => i.kind === 'pointer_offscreen'));
        const overlaps = intervals.filter((i) => i.kind === 'text_overlap');
        assert.equal(overlaps.length, 2, JSON.stringify(intervals));
        assert(overlaps.some((i) => i.message.includes('潮起') && i.message.includes('00:02')));
        const clear = overlaps.find((i) => i.elementIds.includes('old'));
        assert.equal(clear?.fromSec, 2 / 30);
        assert.equal(clear?.toSec, 3 / 30);
        assert(intervals.some((i) => i.kind === 'text_occluded' && /小标题.*path/.test(i.message)));
      },
      { frames: new OffscreenFrameInspector() },
    ),
  )
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );

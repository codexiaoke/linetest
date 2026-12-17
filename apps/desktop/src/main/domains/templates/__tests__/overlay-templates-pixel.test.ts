import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  DEFAULT_WORK_VISUAL_THEME,
  NEWS_PRODUCT_OVERLAY_IDS,
  OVERLAY_TEMPLATE_IDS,
} from '@linetest/contracts';
import { it } from 'vitest';
import { transpileCustomSceneSource } from '../../../infra/media/custom-scene-compiler.js';
import { buildSceneTemplate } from '../stage/scene-templates.js';

const vlogPixelCases = [
  ...['top_left', 'top_right', 'bottom_left', 'bottom_right'].map((placement, i) => ({
    id: 'overlay_polaroid_note' as const,
    props: {
      placement,
      title: '夏'.repeat(16),
      note: '记'.repeat(28),
      date: '日'.repeat(16),
      tiltDegrees: i % 2 === 0 ? -6 : 6,
    },
  })),
  ...['center', 'bottom_left'].map((placement) => ({
    id: 'overlay_chapter_card' as const,
    props: {
      placement,
      chapter: '章'.repeat(16),
      title: '海'.repeat(16),
      subtitle: '潮'.repeat(32),
    },
  })),
  {
    id: 'overlay_camera_rec' as const,
    props: { cameraLabel: '机'.repeat(24), meta: '光'.repeat(32), timecodeOffsetSec: 3599 },
  },
  ...['center', 'top_left', 'bottom_left'].map((placement) => ({
    id: 'overlay_vlog_title' as const,
    props: { placement, title: '盛'.repeat(18), subtitle: '海'.repeat(36), meta: '岸'.repeat(28) },
  })),
  ...['top_left', 'top_right', 'bottom_left'].map((placement) => ({
    id: 'overlay_location_stamp' as const,
    props: {
      placement,
      location: '湾'.repeat(20),
      timeLabel: '时'.repeat(16),
      caption: '风'.repeat(24),
    },
  })),
];

// 与其他桌面实测共用 Electron 开关。在同一块真实画布上反复跳帧，
// 读取 RGBA，并用 Chromium 的实际字形度量检查长文本及黑边动画中途的位置。
const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
it.skipIf(!electron)(
  '真实 Canvas 横竖屏逐像素验证留白、字形边界与乱序抽帧',
  async () => {
    if (!electron) return;
    const root = mkdtempSync(join(tmpdir(), 'lt-vlog-pixels-'));
    try {
      const cases = [
        ...OVERLAY_TEMPLATE_IDS.map((id) => ({ id, props: undefined })),
        ...vlogPixelCases,
        { id: 'overlay_camera_rec' as const, props: { showCrosshair: true } },
        {
          id: 'overlay_letterbox_caption' as const,
          props: {
            barHeightRatio: 0.06,
            barOpacity: 0.55,
            caption: '沙'.repeat(32),
            dateStamp: '日'.repeat(18),
            filmStock: '胶'.repeat(24),
          },
        },
        {
          id: 'overlay_letterbox_caption' as const,
          props: { barHeightRatio: 0.14, barOpacity: 1 },
        },
        { id: 'overlay_letterbox_caption' as const, props: { dateStamp: '2026.07.18' } },
        { id: 'overlay_letterbox_caption' as const, props: { caption: '只有短句' } },
      ].map(({ id, props }) => {
        const built = buildSceneTemplate(id, props);
        const source = transpileCustomSceneSource(built.code, id + '.ts', 'canvas2d');
        return {
          id,
          props: built.defaultProps,
          url: 'data:text/javascript;base64,' + Buffer.from(source).toString('base64'),
        };
      });
      writeFileSync(
        join(root, 'frames.html'),
        `<script>
    window.run = async () => {
      for (const {id, props, url} of ${JSON.stringify(cases)}) {
        const {renderFrame,measureElements} = await import(url);
        for (const [width,height] of [[640,360],[360,640]]) {
          const g = new OffscreenCanvas(width,height).getContext('2d',{willReadFrequently:true});
          const ctx = {width,height,props,ctx2d:g,clear:()=>g.clearRect(0,0,width,height),theme:${JSON.stringify(DEFAULT_WORK_VISUAL_THEME)}};
          const newsProduct = ${JSON.stringify(NEWS_PRODUCT_OVERLAY_IDS)}.includes(id);
          let boxes, drawn;
          function check(ok, reason) {
            if (!ok) throw Error([id, props.placement, width, ctx.progress, reason].join(' / '));
          }
          const inside = (x,y,b,pad=0) => x >= Math.floor(b.x)-pad && x <= Math.ceil(b.x+b.width)+pad && y >= Math.floor(b.y)-pad && y <= Math.ceil(b.y+b.height)+pad;
          const fillText = g.fillText.bind(g);
          g.fillText = (value,x,y,limit) => {
            if (g.globalAlpha > 0) {
              const m = g.measureText(value), scale = Math.min(1,limit/m.width);
              const transform = g.getTransform();
              const left = transform.transformPoint({x:x-m.actualBoundingBoxLeft*scale,y:y-m.actualBoundingBoxAscent});
              const right = transform.transformPoint({x:x+m.actualBoundingBoxRight*scale,y:y+m.actualBoundingBoxDescent});
              if (id !== 'overlay_news_ticker' || value === props.label) check(boxes.some(b => inside(left.x,left.y,b) && inside(right.x,right.y,b)), '字形超出上报范围 ' + value);
              drawn.push(value);
            }
            fillText(value,x,y,limit);
          };
          let reference;
          for (const frame of [50,0,4,97,100,14,6,50]) {
            ctx.progress = frame/100;
            ctx.timeSec = frame/30;
            ctx.fps = {numerator:30,denominator:1};
            ctx.localFrame = frame;
            ctx.totalFrames = 101;
            const elements = measureElements(ctx);
            if (newsProduct) check(elements.length === 1 && elements[0].opaqueBackdrop === false, '透明层测量标记');
            boxes = elements.map(e=>e.box);
            drawn = [];
            renderFrame(ctx);
            const pixels = g.getImageData(0,0,width,height).data;
            let count = 0;
            for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
              if (!pixels[(y*width+x)*4+3]) continue;
              count++;
              const fringe = pixels[(y*width+x)*4+3] < 32 ? 1 : 0;
              check(boxes.some(b=>inside(x,y,b,fringe)), '非透明像素超出测量框');
              if (id === 'overlay_camera_rec' && !props.showCrosshair) {
                check(x < width*0.1 || x > width*0.9 || y < height*0.3 || y > height*0.6, '中央不透明');
              }
              if (id === 'overlay_letterbox_caption') check(y < height*0.15 || y >= height*0.85,'中央区域被绘制');
            }
            if (frame === 0 || frame === 100) {
              if (newsProduct) check(count > 0,'帧中心采样应始终可见');
              else check(count === 0,'首尾帧有残影');
            }
            if (id === 'overlay_camera_rec' && (frame === 14 || frame === 50)) {
              const box = boxes[0], u = Math.min(width,height)/1080;
              const idx = 4*(Math.floor(box.y+24*u)*width+Math.floor(box.x+22*u));
              // 熄灯时仍有半透明的深色底板，取灯芯红色通道区分亮灭。
              check((pixels[idx] > 200) === (Math.floor(ctx.timeSec*2)%2 === 0), '录制灯节拍错误');
              const whole = Math.floor(ctx.timeSec + props.timecodeOffsetSec);
              const stamp = [Math.floor(whole/3600),Math.floor(whole/60)%60,whole%60].map(n=>String(n).padStart(2,'0')).join(':');
              check(drawn.includes('REC '+stamp), '时间码未按本地帧计时');
              const center = 4*((height/2)*width+width/2);
              check((pixels[center+3] > 0) === props.showCrosshair, '准星开关错误');
            }
            if (frame === 50) {
              check(count > 0 && count < width*height*0.5,'未保留实拍留白');
              if (id === 'overlay_camera_rec') check(count < width*height*0.2,'取景框占用超过两成画幅');
              if (id === 'overlay_letterbox_caption') {
                check(pixels[3] === Math.round(255*(props.barOpacity ?? 0.92)),'黑边不透明度');
                check(drawn.length === Number(Boolean(props.caption))+Number(Boolean(props.dateStamp))+Number(Boolean(props.filmStock)), '边带文字缺失');
              } else check(drawn.length > 0,'未绘制标题文字');
              if (reference) check(pixels.every((v,i)=>v===reference[i]),'乱序回看像素变化');
              reference = pixels;
            }
          }
        }
      }
    };
    </script>`,
      );
      const script = join(root, 'pixel-check.cjs');
      writeFileSync(
        script,
        `
      const {app,BrowserWindow} = require('electron');
      app.setPath('userData',__dirname);
      app.whenReady().then(async () => {
        const window = new BrowserWindow({show:false});
        await window.loadFile(require('node:path').join(__dirname,'frames.html'));
        await window.webContents.executeJavaScript('window.run()');
        app.exit(0);
      }).catch(error=>{console.error(error);app.exit(1);});
    `,
      );
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      await promisify(execFile)(electron, [script], {
        env,
        timeout: 30_000,
        killSignal: 'SIGKILL',
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  35_000,
);

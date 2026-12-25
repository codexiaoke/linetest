import assert from 'node:assert/strict';
import { app } from 'electron';
import { withRasterizer } from '../../domains/export/index.js';

app.setPath('userData', process.cwd());
app.on('window-all-closed', () => {});

const widthPx = 3840;
const heightPx = 2160;

// 强制多层占满 4K 视口，稳定施加与推拉叠化相同的合成分块压力，不依赖真实作品。
const layers = Array.from(
  { length: 20 },
  (_, i) =>
    `<g opacity=".3" style="will-change:transform" transform="translate(${i} 0)">
    <path d="M0 0L3840 2160V0Z" fill="#334455"/><path stroke="red" d="M0 0L3840 2160"/>
  </g>`,
).join('');

function crossfade(frame: number) {
  const zoom = 3.5 - frame / 10;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="3840" height="2160" style="display:block;isolation:isolate;overflow:hidden">
    <rect width="3840" height="2160" fill="#142842"/>
    <g opacity="${(frame + 1) / 25}" transform="translate(1920 1080) scale(${zoom}) translate(-1920 -1080)">${layers}</g>
    <rect x="640" y="320" width="2560" height="1520" fill="rgb(${200 + frame},58,97)"/>
  </svg>`;
}

async function run() {
  await withRasterizer(
    { widthPx, heightPx, aspectRatio: '16:9' },
    new AbortController().signal,
    async (r) => {
      assert(r.captureRaw);
      for (let frame = 0; frame < 24; frame++) {
        const html = crossfade(frame);
        const raw: Awaited<ReturnType<typeof r.captureRaw>> = await r.captureRaw(html);
        const bytes: Buffer = Buffer.isBuffer(raw) ? raw : raw.bytes;
        // 采样多处可检出局部缺块，颜色序号可区分提前截取、陈旧帧和完整帧。
        for (const y of [350, 1080, 1800]) {
          for (const x of [680, 1920, 3150]) {
            const pixel = bytes.readUInt32LE((y * widthPx + x) * 4);
            assert.equal(
              pixel,
              0xff003a61 + (200 + frame) * 65536,
              `帧 ${frame} 前景缺失或滞后 @${x},${y}`,
            );
          }
        }
      }
      const same = await r.captureRaw(crossfade(23));
      assert(!Buffer.isBuffer(same) && same.reused);
      // 切换到普通 DOM 再回到 SVG，确保没有旧的画布或迟到的 paint 覆盖本帧。
      const dom = await r.captureRaw('<div style="width:100%;height:100%;background:lime"></div>');
      assert(!Buffer.isBuffer(dom) && dom.bytes.readUInt32LE(0) === 0xff00ff00);
      const back = await r.captureRaw(crossfade(0));
      assert(
        !Buffer.isBuffer(back) &&
          back.bytes.readUInt32LE((1080 * widthPx + 1920) * 4) === 0xffc83a61,
      );
    },
  );
  await withRasterizer(
    { widthPx: heightPx, heightPx: widthPx, aspectRatio: '9:16', overlayClipIds: new Set() },
    new AbortController().signal,
    async (r) => {
      assert(r.captureRaw);
      const frame = (width: string) => `<svg width="100%" height="100%" style="display:block">
        <rect width="${width}" height="100%" fill="red"/></svg>`;
      // 竖屏透明包装层须清掉上帧的像素，百分比尺寸不能退化到浏览器的默认画布大小。
      const full = await r.captureRaw(frame('100%'));
      assert(
        !Buffer.isBuffer(full) && full.bytes.readUInt32LE(full.bytes.length - 4) === 0xffff0000,
      );
      const partial = await r.captureRaw(frame('50%'));
      assert(!Buffer.isBuffer(partial));
      assert.equal(partial.bytes.readUInt32LE(0), 0xffff0000);
      assert.equal(partial.bytes.readUInt32LE(partial.bytes.length - 4), 0);
    },
  );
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

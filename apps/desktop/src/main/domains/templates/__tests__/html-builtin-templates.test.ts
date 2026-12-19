import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import {
  ACTIVE_BUILTIN_HTML_TEMPLATE_IDS,
  ACTIVE_SCENE_TEMPLATE_IDS,
  DEFAULT_WORK_VISUAL_THEME,
  BUILTIN_HTML_TEMPLATE_IDS,
  BUILTIN_STYLE_KITS,
  HTML_BUILTIN_RUNTIME_VERSION,
  TICKS_PER_SECOND,
  ComponentTemplateMetaSchema,
  EditProposalSchema,
  formatSceneTemplateHeader,
  resolveTemplateProps,
  WorkDocumentSchema,
  type ComponentTemplateMeta,
  type CustomScene,
  type WorkVisualTheme,
} from '@linetest/contracts';
import { resolveTimeline } from '@linetest/core';
import {
  compileCustomSceneModule,
  computeSubtitleOccupiedBounds,
  evalFrame,
  evaluateCustomSceneElements,
  evaluateHtmlCustomScene,
  evaluateHtmlScenePointerClicks,
  inspectFrameLayout,
  MOTION_TOOLKIT,
  normalizeCustomSceneHtml,
  prepareWorkScenes,
  type HtmlSceneContext,
  type HtmlSceneFrame,
} from '@linetest/scene-runtime';
import { coreDomain } from '../../../infra/ports.js';
import { transpileCustomSceneSource } from '../../../infra/media/custom-scene-compiler.js';
import {
  assertTemplateSources,
  builtinHtmlMaterializer,
  createBuiltinTemplateProvider,
  TemplateRegistry,
} from '../index.js';
import {
  BUILTIN_HTML_COMPONENTS,
  buildBuiltinHtmlTemplate,
  validateBuiltinHtmlTemplateProps,
} from '../html-builtin/index.js';

const views = [
  { aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 },
  { aspectRatio: '9:16', widthPx: 1080, heightPx: 1920 },
] as const;
type View = (typeof views)[number];
const path = 'scenes/original.ts';

function fixture(meta: ComponentTemplateMeta, view: View, visualTheme: WorkVisualTheme) {
  const range = { startTick: 0, endTick: meta.defaultDurationTicks };
  function track(kind: string, payload: object) {
    return {
      id: 'track-' + kind,
      kind,
      title: kind,
      clips: [
        {
          id: kind,
          title: kind,
          range,
          cues: [],
          effects: [],
          locks: { locked: false, elementIds: [] },
          aspectOverrides: {},
          provenance: [],
          activeTakeId: 'a',
          takes: [{ id: 'a', label: '原稿', payload }],
        },
      ],
    };
  }
  return WorkDocumentSchema.parse({
    ...coreDomain.create('双行字幕排版', view.aspectRatio),
    visualTheme,
    tracks: [
      track(meta.trackPreference, {
        kind: 'custom_scene',
        path,
        runtime: 'html',
        templateId: meta.id,
        props: meta.defaultProps,
      }),
      track('voice', {
        kind: 'narration',
        text: '第一行留给画面里的问题\n第二行验证字幕的净空',
        words: [],
      }),
    ],
  });
}

function context(
  meta: ComponentTemplateMeta,
  view: View,
  theme: WorkVisualTheme,
  frameIndex: number,
): HtmlSceneContext {
  const totalFrames = (meta.defaultDurationTicks / TICKS_PER_SECOND) * 30;
  return {
    frameIndex,
    localFrame: frameIndex,
    totalFrames,
    progress: frameIndex / (totalFrames - 1),
    width: view.widthPx,
    height: view.heightPx,
    fps: { numerator: 30, denominator: 1 },
    clipId: meta.trackPreference,
    props: meta.defaultProps,
    theme,
    motion: MOTION_TOOLKIT,
    timeSec: frameIndex / 30,
  };
}

function auditSource(meta: ComponentTemplateMeta, source: string, ctx: HtmlSceneContext) {
  const mod = compileCustomSceneModule(source, 'html');
  const raw = mod.renderFrame(ctx) as HtmlSceneFrame;
  expect(raw.opaqueBackdrop).toBe(meta.opaqueBackdrop);
  expect(normalizeCustomSceneHtml(raw.html, raw.css).diagnostics).toEqual([]);
  const frame = evaluateHtmlCustomScene(source, ctx);
  expect(frame.diagnostics).toEqual([]);
  expect(frame.issues).toEqual([]);
  expect(frame.svg).toMatch(/^<foreignObject .*<\/foreignObject>$/s);
  // 内嵌 JPEG 的 Base64 字母可随机拼出 NaN，数值检查覆盖除完整图片载荷外的所有标记。
  const svg = frame.svg.replace(/data:image\/jpeg;base64,[A-Za-z0-9+/]+=*(?=")/g, '');
  expect(svg).not.toMatch(/NaN|undefined|Infinity/);
  expect(frame.svg).toContain(ctx.theme.accent);
  expect(frame.svg).toContain(ctx.theme.background);
  expect(frame.elements).toEqual(evaluateCustomSceneElements(source, ctx, 'html'));
  if (!meta.opaqueBackdrop) expect(frame.opaqueBackdrop).toBe(false);
  if (ctx.frameIndex > 0) expect(frame.elements?.length).toBeGreaterThan(0);
  expect(evaluateHtmlCustomScene(source, ctx)).toEqual(frame);
  return frame;
}

async function auditTimeline(
  meta: ComponentTemplateMeta,
  view: View,
  theme: WorkVisualTheme,
  source: string,
) {
  const work = fixture(meta, view, theme);
  const prepared = await prepareWorkScenes(work, resolveTimeline(work));
  const total = (meta.defaultDurationTicks / TICKS_PER_SECOND) * 30;
  const bottom = computeSubtitleOccupiedBounds(view).topPx;
  const compiled = transpileCustomSceneSource(source, path, 'html');
  for (const index of [0, Math.floor(total * 0.08), Math.floor(total / 2), total - 1]) {
    const ctx = context(meta, view, theme, index);
    const result = auditSource(meta, source, ctx);
    const frame = evalFrame(prepared, index, view, {}, { [path]: compiled });
    const scene = frame.layers.find((l) => l.trackKind === meta.trackPreference);
    expect(scene?.htmlProbe?.svg).toContain('foreignObject');
    expect(scene?.elements.slice(1).map((e) => e.box)).toEqual(result.elements?.map((e) => e.box));
    expect(frame.layers.find((l) => l.trackKind === 'voice')?.elements[0]).toBeDefined();
    expect(inspectFrameLayout(frame), view.aspectRatio + ' ' + meta.id + ' F' + index).toEqual([]);
    for (const { box } of result.elements ?? []) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(ctx.width);
      expect(box.y + box.height).toBeLessThanOrEqual(bottom);
    }
  }
}

it('目录与物化器一一对应，字段默认值与无参物化相同', () => {
  expect(BUILTIN_HTML_COMPONENTS.map((m) => m.id)).toEqual(BUILTIN_HTML_TEMPLATE_IDS);
  expect(BUILTIN_HTML_COMPONENTS.filter((m) => !m.opaqueBackdrop)).toHaveLength(6);
  for (const meta of BUILTIN_HTML_COMPONENTS) {
    expect(ComponentTemplateMetaSchema.parse(meta)).toEqual(meta);
    expect(meta.trackPreference).toBe(meta.opaqueBackdrop ? 'main' : 'overlay');
    const built = buildBuiltinHtmlTemplate(meta.id);
    expect(built.source.split('\n')[0]).toBe(
      formatSceneTemplateHeader(meta.id, HTML_BUILTIN_RUNTIME_VERSION),
    );
    expect(built.source).not.toMatch(
      /https?:\/\/|<script|\bon\w+=|\b(?:window|document|crypto|animation|transition)\b/i,
    );
    expect(built).toMatchObject({
      props: meta.defaultProps,
      durationTicks: meta.defaultDurationTicks,
      opaqueBackdrop: meta.opaqueBackdrop,
      runtime: 'html',
    });
    expect(Object.fromEntries(meta.propsFields.map((f) => [f.key, f.defaultValue]))).toEqual(
      built.props,
    );
    expect(() => buildBuiltinHtmlTemplate(meta.id, { extra: true })).toThrow('extra');
  }
});

it.each(BUILTIN_HTML_COMPONENTS)(
  '$id 在两种画幅和全部内置风格下，纯帧、净化、合成与字幕排版一致',
  async (meta) => {
    const { source } = buildBuiltinHtmlTemplate(meta.id);
    for (const view of views) {
      for (const kit of BUILTIN_STYLE_KITS)
        await auditTimeline(meta, view, kit.visualTheme, source);
    }
  },
);

it('非法数组、枚举、目标行和绑定均在物化前拒绝', () => {
  const cases: [string, object][] = [
    ['html_missing', {}],
    ['html_kinetic_headline', { lines: ['单行'] }],
    ['html_bento_showcase', { cards: ['缺分隔符', '标签||说明'] }],
    ['html_talking_editorial_card', { points: ['一', '二', '三', '四', '五'] }],
    ['html_talking_punch_banner', { placement: 'bottom' }],
    ['html_talking_tech_hud', { metrics: ['空读数|'] }],
    ['html_app_walkthrough_frame', { items: ['甲', '乙', '丙'], activeIndex: 3 }],
    ['html_principle_architecture', { steps: ['一', '二'] }],
    ['html_vlog_dv_finder', { batteryPct: 101 }],
    ['html_quote_spotlight', { quote: { $var: 'x', other: 1 } }],
    ['html_outro_cta_card', { takeaways: [] }],
  ];
  for (const [id, props] of cases) {
    expect(validateBuiltinHtmlTemplateProps(id, props).ok).toBe(false);
    expect(() => buildBuiltinHtmlTemplate(id, props)).toThrow();
  }
});

it('保留字段与数组项的作品变量，文案只能进入文本节点', () => {
  const ref = { $var: 'msg' };
  const id = 'html_kinetic_headline';
  const bound = { eyebrow: ref, lines: [ref, '原文'] };
  const { source, props } = buildBuiltinHtmlTemplate(id, bound);
  expect(props).toMatchObject(bound);
  const value = '<img onerror="x">&';
  const data = resolveTemplateProps(id, props, [{ id: 'msg', label: '示例', value }]);
  expect(data).toMatchObject({ eyebrow: value, lines: [value, '原文'] });
  const ctx = context(
    ComponentTemplateMetaSchema.parse(BUILTIN_HTML_COMPONENTS[0]),
    views[0],
    BUILTIN_STYLE_KITS[0]?.visualTheme ?? DEFAULT_WORK_VISUAL_THEME,
    60,
  );
  const frame = evaluateHtmlCustomScene(source, { ...ctx, props: data });
  expect(frame.svg).toContain('&lt;img');
  expect(frame.svg).not.toContain('<img');
  expect(frame.diagnostics).toEqual([]);
});

it('光标与按压表只点选指定行，按 action 展示中性结果胶囊且不含演示硬编码文案', () => {
  const { source, props } = buildBuiltinHtmlTemplate('html_app_walkthrough_frame', {
    activeIndex: 2,
    action: 'enable',
    device: 'phone',
  });
  const clicks = evaluateHtmlScenePointerClicks(source, {
    width: 1920,
    height: 1080,
    durationSec: 6,
    props,
  });
  expect(clicks).toMatchObject([{ target: 'setting-2' }]);
  const at = clicks[0]?.at ?? 0;
  expect(at).toBeCloseTo(2.16);
  const scene = (timeSec: number) =>
    evaluateHtmlCustomScene(source, {
      width: 1920,
      height: 1080,
      durationSec: 6,
      clipId: 'app',
      props,
      timeSec,
      frameIndex: 60,
      totalFrames: 180,
      localFrame: 60,
      progress: timeSec / 6,
      fps: { numerator: 30, denominator: 1 },
      theme: BUILTIN_STYLE_KITS[0]?.visualTheme ?? DEFAULT_WORK_VISUAL_THEME,
    }).svg;
  expect(scene(at)).toContain('data-lt-pointer="touch"');
  expect(scene(at)).not.toContain('避坑');
  expect(scene(at)).not.toContain('推荐');
  expect(scene(at + 0.2)).toContain('已开启');
});

function metaWithProps(id: string, props: object) {
  const meta = BUILTIN_HTML_COMPONENTS.find((m) => m.id === id);
  if (!meta) throw new Error(id);
  return { ...meta, defaultProps: buildBuiltinHtmlTemplate(id, props).props };
}

it('逐帧回归竖屏弹簧过冲，含不同的行数与拼贴布局', async () => {
  const view = views[1];
  const cases = [
    metaWithProps('html_kinetic_headline', { lines: ['光', '影'] }),
    metaWithProps('html_kinetic_headline', {}),
    metaWithProps('html_kinetic_headline', { lines: ['看', '光', '落', '下'] }),
    metaWithProps('html_bento_showcase', {}),
    metaWithProps('html_bento_showcase', { cards: ['重量|2 kg|含电池', '尺寸|5 cm|直径'] }),
    metaWithProps('html_talking_punch_banner', {}),
    metaWithProps('html_outro_cta_card', {}),
  ];
  for (const meta of cases) {
    const work = fixture(meta, view, DEFAULT_WORK_VISUAL_THEME);
    const prepared = await prepareWorkScenes(work, resolveTimeline(work));
    const { source, durationTicks } = buildBuiltinHtmlTemplate(meta.id);
    for (let i = 0; i < (durationTicks / TICKS_PER_SECOND) * 30; i++) {
      const frame = evalFrame(prepared, i, view, {}, { [path]: source });
      expect(inspectFrameLayout(frame), meta.id + ' F' + i).toEqual([]);
    }
  }
});

it('旅行角标与口播卡避开画面中心，取景框按四角分别测量', () => {
  for (const meta of BUILTIN_HTML_COMPONENTS.filter((m) => !m.opaqueBackdrop)) {
    const positions = meta.propsFields.find((f) => f.key === 'placement')?.options ?? [''];
    for (const placement of positions) {
      const { source, props } = buildBuiltinHtmlTemplate(meta.id, placement ? { placement } : {});
      for (const view of views) {
        const ctx = context(meta, view, DEFAULT_WORK_VISUAL_THEME, 30);
        const frame = evaluateHtmlCustomScene(source, { ...ctx, props });
        const count =
          meta.id === 'html_vlog_dv_finder' ? 4 : meta.id === 'html_vlog_film_diary' ? 3 : 1;
        expect(frame.elements).toHaveLength(count);
        const hits = frame.elements?.filter(
          ({ box: b }) =>
            b.x < ctx.width / 2 &&
            b.x + b.width > ctx.width / 2 &&
            b.y < ctx.height / 2 &&
            b.y + b.height > ctx.height / 2,
        );
        expect(hits).toEqual([]);
      }
    }
  }
});

// 只有 Chromium 知道中文字体的实际行高。用公开浏览器入口复测真实排版，
// 避免 JS 上报框在安全区内、框内文字却已被截断。
async function bundleMeasurement(root: string) {
  const { build } = await import('vite');
  const entry = fileURLToPath(new URL('./measure-builtin.js', import.meta.url));
  await build({
    configFile: false,
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    logLevel: 'error',
    plugins: [
      {
        name: 'builtin-html-measurement',
        resolveId(id) {
          if (id === entry) return id;
        },
        load(id) {
          if (id === entry)
            return "export {measureHtmlLayout} from '@linetest/scene-runtime/browser'";
        },
      },
    ],
    build: {
      outDir: root,
      emptyOutDir: false,
      lib: { entry, formats: ['iife'], name: 'runtime', fileName: () => 'measure.js' },
    },
  });
}

function probes(meta: ComponentTemplateMeta, view: View) {
  const { source } = buildBuiltinHtmlTemplate(meta.id);
  const total = (meta.defaultDurationTicks / TICKS_PER_SECOND) * 30;
  return BUILTIN_STYLE_KITS.flatMap((kit) =>
    [0, Math.floor(total * 0.08), Math.floor(total / 2), total - 1].map((i) => {
      const ctx = context(meta, view, kit.visualTheme, i);
      const { probe, elements } = evaluateHtmlCustomScene(source, ctx);
      return { key: [meta.id, view.aspectRatio, kit.id, i], probe, elements };
    }),
  );
}

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
it.skipIf(!electron)(
  '离屏实测所有画件没有截字，前景与宿主测量框相差不超过半像素',
  async () => {
    if (!electron) return;
    const root = mkdtempSync(join(tmpdir(), 'lt-html-frames-'));
    try {
      await bundleMeasurement(root);
      const scenes = [
        ...BUILTIN_HTML_COMPONENTS,
        metaWithProps('html_beacon', {
          title: '等一班晚渡',
          kicker: '厦门夜游',
          variant: 'crescent',
        }),
        metaWithProps('html_citrus', { title: '青浪', kicker: '青柠苏打', variant: 'lime' }),
        metaWithProps('html_ink', { title: '冬日初雪映梅枝', kicker: '' }),
        metaWithProps('html_halftone_poster', { title: '爵士音乐节', subject: 'sax' }),
        metaWithProps('html_halftone_poster', { title: '声场 WAVE', kicker: 'LIVE' }),
      ];
      const cases = scenes.flatMap((m) => views.flatMap((v) => probes(m, v)));
      writeFileSync(join(root, 'cases.json'), JSON.stringify(cases));
      writeFileSync(
        join(root, 'index.html'),
        '<!doctype html><meta charset="utf-8"><script src="measure.js"></script><body></body>',
      );
      const runner = join(root, 'check.cjs');
      writeFileSync(
        runner,
        `
     const {app,BrowserWindow}=require('electron');
     app.setPath('userData',__dirname);
     app.whenReady().then(async()=>{
       const win=new BrowserWindow({show:false,width:1920,height:1920});
       win.webContents.on("console-message",e=>{if(e.level==="error")console.error(e.message)});
       await win.loadFile(require('node:path').join(__dirname,'index.html'));
       for(const {key,probe,elements} of require('./cases.json')){
         const layout=await win.webContents.executeJavaScript('runtime.measureHtmlLayout('+JSON.stringify(probe)+')');
         if(layout.overflow.length)throw Error(key+' 截字 '+JSON.stringify(layout.overflow));
         if(key[0]==='html_halftone_poster' && layout.textBoxes?.some(line=>line.coveredBy))
           throw Error(key+' 海报文字被遮挡 '+JSON.stringify(layout.textBoxes.find(line=>line.coveredBy)));
         for(const {id,box} of elements){
           const node=layout.nodes.find(n=>n.id===id);
           if(!node||Object.keys(box).some(k=>Math.abs(box[k]-node[k])>.5))throw Error(key+' 测量不符 '+id);
         }
       }
       app.exit(0);
     }).catch(error=>{console.error(error);app.exit(1)});
   `,
      );
      const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, LINETEST_CONFIG_DIR: root };
      delete env.ELECTRON_RUN_AS_NODE;
      await promisify(execFile)(electron, [runner], { env, timeout: 30000, killSignal: 'SIGKILL' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  40000,
);

it('默认内置注册表聚合全部画件与风格，assertTemplateSources 核验内置 HTML 与个人画件', async () => {
  const registry = new TemplateRegistry({
    providers: [createBuiltinTemplateProvider()],
    htmlMaterializer: builtinHtmlMaterializer,
  });
  const catalog = await registry.refresh();
  expect(catalog.components).toHaveLength(57);
  expect(catalog.styleKits).toHaveLength(19);
  const active = catalog.components
    .filter((item) => item.catalogTier !== 'legacy')
    .map((item) => item.id);
  expect(new Set(active)).toEqual(
    new Set([...ACTIVE_BUILTIN_HTML_TEMPLATE_IDS, ...ACTIVE_SCENE_TEMPLATE_IDS]),
  );
  const built = registry.materializeComponent({
    templateId: 'html_kinetic_headline',
    props: { eyebrow: '开场', lines: ['第一行', '第二行'] },
  });
  expect(built.runtime).toBe('html');
  expect(built.opaqueBackdrop).toBe(true);
  const root = mkdtempSync(join(tmpdir(), 'lt-html-assert-'));
  try {
    mkdirSync(join(root, 'scenes', '.staging'), { recursive: true });
    const makeProposal = (stagingPath: string, templateId: string, props: CustomScene['props']) =>
      EditProposalSchema.parse({
        summary: '插入画件',
        stagingScenePaths: [stagingPath],
        commands: [
          {
            type: 'add_clip',
            trackId: 'main',
            clip: {
              id: 'c1',
              title: '标题',
              range: { startTick: 0, endTick: built.durationTicks },
              activeTakeId: 't1',
              takes: [
                {
                  id: 't1',
                  label: '默认',
                  payload: {
                    kind: 'custom_scene',
                    path: stagingPath,
                    runtime: 'html',
                    templateId,
                    props,
                  },
                },
              ],
            },
          },
        ],
      });
    const work = WorkDocumentSchema.parse({
      schemaVersion: 1,
      metadata: { id: 'w1', title: '测试' },
      aspectRatio: '16:9',
      fps: { numerator: 30, denominator: 1 },
      visualTheme: DEFAULT_WORK_VISUAL_THEME,
      tracks: [{ id: 'main', kind: 'main', title: '主轨', clips: [] }],
      transitions: [],
      annotations: [],
      assets: [],
    });
    const stagingPath = 'scenes/.staging/kinetic-1.ts';
    writeFileSync(join(root, stagingPath), built.source);
    const htmlProposal = makeProposal(stagingPath, 'html_kinetic_headline', built.props);
    expect(() => assertTemplateSources(root, work, htmlProposal)).not.toThrow();
    writeFileSync(join(root, stagingPath), built.source + '\n// tampered');
    expect(() => assertTemplateSources(root, work, htmlProposal)).toThrow('源码');
    const userPath = 'scenes/.staging/user-1.ts';
    const userProposal = makeProposal(userPath, 'user_brand_intro', {});
    writeFileSync(
      join(root, userPath),
      'export function renderFrame() { return { html: "<div>ok</div>" }; }',
    );
    expect(() => assertTemplateSources(root, work, userProposal)).not.toThrow();
    writeFileSync(
      join(root, userPath),
      'export function renderFrame() { return { html: String(Math.random()) }; }',
    );
    expect(() => assertTemplateSources(root, work, userProposal)).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('海报复用同一源码，换题、改字和时长不丢落版，两个画幅都能自适应', () => {
  const id = 'html_halftone_poster';
  const { source } = buildBuiltinHtmlTemplate(id);
  const art = new Set<string>();
  for (const subject of ['vinyl', 'sax', 'synth', 'book', 'custom']) {
    const props = { subject, title: '春日放映 SPRING', kicker: '<特别场>', bpm: 120 };
    const meta = metaWithProps(id, props);
    expect(buildBuiltinHtmlTemplate(id, props).source).toBe(source);
    const first = (i: number) =>
      evaluateHtmlCustomScene(source, context(meta, views[1], DEFAULT_WORK_VISUAL_THEME, i));
    art.add(first(0).svg);
    expect(first(0).svg).toContain('&lt;');
    expect(first(0).svg).not.toContain('<特别场>');
    expect(first(0).elements?.some((e) => e.id === 'subject')).toBe(subject !== 'custom');
    expect(first(0).svg).not.toEqual(first(38).svg);
    for (const view of views) {
      for (const seconds of [4, 12, 15]) {
        const frame = (i: number) =>
          evaluateHtmlCustomScene(
            source,
            context(
              { ...meta, defaultDurationTicks: seconds * TICKS_PER_SECOND },
              view,
              DEFAULT_WORK_VISUAL_THEME,
              i,
            ),
          );
        const tail = frame(seconds * 30 - 1);
        expect(frame(seconds * 30 - 15).svg).toEqual(tail.svg);
        expect(tail.elements?.find((e) => e.id === 'title')?.box.x).toBe(
          view.aspectRatio === '9:16' ? 76 : 120,
        );
      }
    }
  }
  expect(art.size).toBe(5);
  for (const props of [{ subject: 'other' }, { bpm: 20 }, { title: '字'.repeat(33) }])
    expect(validateBuiltinHtmlTemplateProps(id, props).ok).toBe(false);
});

const posters = BUILTIN_HTML_COMPONENTS.filter((meta) =>
  meta.propsFields.some((field) => field.key === 'variant'),
);

it.each(posters)('$id 可在同一源码上切换图案、替换标题和移除副题，两种画幅都保留尾帧', (meta) => {
  const options = meta.propsFields.find((field) => field.key === 'variant')?.options ?? [];
  expect(options.length).toBeGreaterThan(1);
  const { source } = buildBuiltinHtmlTemplate(meta.id);
  const title = meta.id === 'html_gauge' ? '72.5%' : '新题 <SPRING>';
  for (const view of views) {
    const images = new Set<string>();
    for (const variant of options) {
      const props = { title, kicker: '', variant };
      expect(buildBuiltinHtmlTemplate(meta.id, props).source).toBe(source);
      const scene = {
        ...metaWithProps(meta.id, props),
        defaultDurationTicks: 4 * TICKS_PER_SECOND,
      };
      const frame = (index: number) =>
        evaluateHtmlCustomScene(source, context(scene, view, DEFAULT_WORK_VISUAL_THEME, index)).svg;
      const end = frame(119);
      expect(end).toContain(title === '72.5%' ? title : '&lt;SPRING&gt;');
      expect(end).not.toContain(String(meta.defaultProps.kicker));
      expect(frame(109)).toBe(end);
      expect(frame(27)).not.toBe(end);
      images.add(end);
    }
    expect(images.size).toBe(options.length);
  }
});

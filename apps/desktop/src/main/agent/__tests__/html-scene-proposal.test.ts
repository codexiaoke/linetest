import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ClipSchema, VideoToolSchemas, type WorkDocument } from '@linetest/contracts';
import * as runtime from '@linetest/scene-runtime';
import { runExportPreflight } from '../../domains/export/export-preflight.js';
import { JobQueue } from '../../infra/job-queue.js';
import { samplePortraitLayoutWarnings } from '../../domains/media/analysis/portrait-layout-audit.js';
import { coreDomain, unavailableFrames } from '../../infra/ports.js';
import { SessionLog } from '../../domains/work/storage/session-log.js';
import { synthesizeSfxPreset } from '../../domains/speech/audio/sfx-synth.js';
import { videoTool } from '../video-tools/video-tools.js';
import { WorkEditor } from '../../domains/work/editor/work-editor.js';
import { WorkRepository } from '../../domains/work/storage/work-repository.js';

const source = `
export function pointerPath({ durationSec, props }) {
  return [
    {at: durationSec - 0.01, target:'save', click:true},
    {at: 0, x:0.1, y:0.1},
    {at: props.at, target:'save', click:true},
    {at: durationSec, target:'save', click:true}
  ];
}
export function renderFrame({ui, width, height}) {
  return {
    html: '<button data-lt-id="save">' + (ui.pressed('save') ? '保存中' : '保存') + '</button>',
    elements: width < height ? [{id:'edge',box:{x:0,y:0,width:120,height:48}}] : []
  };
}`;
const repos: WorkRepository[] = [];
function fixture(work = coreDomain.create('界面复刻', '16:9'), frames = unavailableFrames) {
  const repo = WorkRepository.create(mkdtempSync(join(tmpdir(), 'lt-html-')), work);
  repos.push(repo);
  const editor = new WorkEditor(repo, new SessionLog(repo.index, () => {}), coreDomain, () => {});
  const queue = new JobQueue();
  const propose = async (options = {}) =>
    VideoToolSchemas.propose_custom_scene.output.parse(
      await videoTool({
        editor,
        queue,
        frames,
        name: 'propose_custom_scene',
        input: {
          runtime: 'html',
          summary: '演示保存',
          label: '保存',
          takeId: 'demo',
          fileName: 'save.ts',
          startTick: 90_000,
          durationTicks: 60_000,
          props: { at: 0.2 },
          code: source,
          ...options,
        },
        request: new AbortController().signal,
      }),
    );
  return { editor, repo, dir: repo.directory, propose };
}
afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.close();
    rmSync(repo.directory, { recursive: true, force: true });
  }
});
function sounds(work: WorkDocument) {
  return work.tracks.filter((t) => t.kind === 'audio').flatMap((t) => t.clips);
}

it.each([0, 5, 6, 7, 15, 29])('第 %i 帧试跑失败时整卡拒绝，不暂存源码或音效', async (frame) => {
  const { repo, dir, propose } = fixture();
  const code = source
    .replace('ui, width, height', 'ui, width, height, localFrame, frameIndex')
    .replace(
      'return {',
      `if(localFrame===${frame} && frameIndex===${45 + frame}) throw Error("保存失败"); return {`,
    );
  await expect(propose({ code })).rejects.toThrow(/界面.*帧.*保存失败/);
  expect(repo.index.pendingCards()).toEqual([]);
  expect(readdirSync(join(dir, 'scenes/.staging'))).toEqual([]);
  expect(readdirSync(join(dir, 'assets/generated'))).toEqual([]);
});

it('新片段按实际点击时刻入轨，裁到片尾，同卡试听、归档、撤销及横竖屏检查', async () => {
  const { repo, editor, dir, propose } = fixture();
  const before = repo.work;
  const result = await propose();
  expect(result).not.toHaveProperty('diagnostics');
  expect(result.card.status).toBe('pending');
  editor.review(result.card.cardId, 'preview');
  const preview = editor.view().work;
  expect(repo.work).toBe(before);
  expect(sounds(preview).map((c) => c.range)).toEqual([
    { startTick: 102_000, endTick: 106_800 },
    { startTick: 149_400, endTick: 150_000 },
  ]);
  const [audio] = preview.assets;
  assert(audio);
  expect(preview.assets).toHaveLength(1);
  expect(readFileSync(join(dir, audio.location.path))).toEqual(synthesizeSfxPreset('click').wav);
  expect(preview.tracks.find((t) => t.id === 'audio')?.clips).toHaveLength(2);
  editor.review(result.card.cardId, 'accept');
  expect(existsSync(join(dir, audio.location.path))).toBe(false);
  const accepted = repo.work;
  expect(sounds(accepted)).toEqual(sounds(preview));
  expect(await runExportPreflight(accepted, dir, { aspectRatios: ['16:9', '9:16'] })).toMatchObject(
    { ok: true },
  );
  // 竖屏故意上报一个贴边框，确保审计实际求过值，没有静默跳过 HTML。
  expect(await samplePortraitLayoutWarnings(accepted, dir)).toContainEqual(
    expect.objectContaining({ elementId: 'edge', reason: 'overflow' }),
  );
  editor.history('undo');
  expect(repo.work).toEqual(before);
  editor.history('redo');
  expect(repo.work).toEqual(accepted);
});

it.each(['reject', 'withdraw', 'supersede'] as const)(
  '%s 清理本卡音效和画面，不改变作品',
  async (action) => {
    const { repo, editor, dir, propose } = fixture();
    const before = repo.work;
    const { card, stagingPath } = await propose();
    editor.review(card.cardId, 'preview');
    const audio = editor.view().work.assets[0];
    assert(audio);
    if (action === 'reject') editor.review(card.cardId, 'reject');
    else if (action === 'withdraw') editor.withdraw(card.cardId, '重新排布');
    else {
      const next = await propose({ supersedesCardId: card.cardId });
      expect(sounds(editor.previewCard(next.card.cardId).work)).toHaveLength(2);
      editor.review(next.card.cardId, 'reject');
    }
    expect(editor.view().status).toBe('base');
    expect(repo.work).toBe(before);
    expect(existsSync(join(dir, stagingPath))).toBe(false);
    expect(existsSync(join(dir, audio.location.path))).toBe(false);
    expect(readdirSync(join(dir, 'assets/generated'))).toEqual([]);
    expect(readdirSync(join(dir, 'scenes/.staging'))).toEqual([]);
  },
);

it('关闭点击音效或使用 SVG 时不入音轨，HTML 仍会检查点击后的画面', async () => {
  const { editor, propose } = fixture();
  const silent = await propose({ clickSound: false });
  expect(silent.card.commands.map((c) => c.type)).toEqual(['add_clip']);
  expect(editor.previewCard(silent.card.cardId).work.assets).toEqual([]);
  const code = source.replace(
    'return {',
    'if(ui.pressed("save")) throw Error("按下异常");return {',
  );
  await expect(propose({ clickSound: false, code })).rejects.toThrow('按下异常');
  const svg = await propose({
    runtime: 'svg',
    clickSound: true,
    code: 'export function pointerPath(){throw Error("不应读取")} export function renderFrame(){return "<svg/>"}',
  });
  expect(svg.card.commands.map((c) => c.type)).toEqual(['add_clip']);
});

it('制卡写入失败，音效和画面一起回收', async () => {
  const { repo, dir, propose } = fixture();
  vi.spyOn(repo, 'saveProposal').mockImplementationOnce(() => {
    throw Error('制卡失败');
  });
  await expect(propose()).rejects.toThrow('制卡失败');
  expect(readdirSync(join(dir, 'scenes/.staging'))).toEqual([]);
  expect(readdirSync(join(dir, 'assets/generated'))).toEqual([]);
});

it('同名源码返修保留旧候选，重排本镜头的点击，关闭音效后同卡移除', async () => {
  const { repo, editor, propose, dir } = fixture();
  const first = await propose();
  editor.review(first.card.cardId, 'accept');
  const original = repo.work;
  const clipId = original.tracks.find((t) => t.kind === 'main')?.clips[0]?.id;
  assert(clipId);
  const next = await propose({
    clipId,
    takeId: 'second',
    props: { at: 0.4 },
    startTick: 0,
    durationTicks: 5,
  });
  expect(next.stagingPath).not.toBe(first.stagingPath);
  const preview = editor.previewCard(next.card.cardId).work;
  expect(preview.tracks.find((t) => t.kind === 'main')?.clips[0]).toMatchObject({
    activeTakeId: 'second',
  });
  expect(sounds(preview).map((c) => c.range.startTick)).toEqual([114_000, 149_400]);
  expect(preview.assets).toEqual(original.assets);
  editor.review(next.card.cardId, 'accept');
  expect(repo.work.tracks.find((t) => t.kind === 'main')?.clips[0]?.takes).toHaveLength(2);
  expect(readFileSync(join(dir, 'scenes/save.ts'), 'utf8')).toBe(source);
  expect(sounds(repo.work)).toEqual(sounds(preview));
  const silent = await propose({ clipId, takeId: 'third', clickSound: false });
  expect(sounds(editor.previewCard(silent.card.cardId).work)).toEqual([]);
  editor.review(silent.card.cardId, 'reject');
  expect(sounds(repo.work)).toEqual(sounds(preview));
  editor.history('undo');
  expect(repo.work).toEqual(original);
});

it('返修不移除独立添加的同款音效，也保留已有其他候选的点击片段', async () => {
  const { repo, editor, propose } = fixture();
  const first = await propose();
  editor.review(first.card.cardId, 'accept');
  const clipId = repo.work.tracks.find((t) => t.kind === 'main')?.clips[0]?.id;
  const [sound] = sounds(repo.work);
  const take = sound?.takes[0];
  assert(clipId && sound && take);
  editor.command([
    { type: 'add_take', clipId: sound.id, take: { ...take, id: 'manual' } },
    {
      type: 'add_clip',
      trackId: 'audio',
      clip: { ...sound, id: 'independent', range: { startTick: 90_000, endTick: 94_800 } },
    },
  ]);
  const next = await propose({ clipId, takeId: 'second', clickSound: false });
  editor.review(next.card.cardId, 'accept');
  expect(new Set(sounds(repo.work).map((c) => c.id))).toEqual(new Set([sound.id, 'independent']));
});

it('复刻候选读取词锚解析后的起点和画幅覆盖，审阅前移动后拒绝过期音效', async () => {
  const work = coreDomain.create('竖屏锚点', '9:16');
  work.fps = { numerator: 24_000, denominator: 1001 };
  const { editor, propose } = fixture(work);
  const first = await propose({ clickSound: false });
  editor.review(first.card.cardId, 'accept');
  const main = editor.repo.work.tracks.find((t) => t.kind === 'main')?.clips[0];
  assert(main);
  const clipId = 'overlay-demo';
  editor.command([
    {
      type: 'add_clip',
      trackId: 'overlay',
      clip: { ...main, id: clipId, cues: [{ id: 'start', label: '开始', atTick: 12_000 }] },
    },
    {
      type: 'set_anchor',
      clipId: main.id,
      anchor: { targetClipId: clipId, cueId: 'start', offsetTicks: 3000 },
    },
    {
      type: 'set_transform',
      clipId: main.id,
      aspectRatio: '9:16',
      transform: {
        x: 0,
        y: 0,
        width: 0.5,
        height: 0.5,
        opacity: 1,
        rotationDegrees: 0,
        blendMode: 'normal',
        fit: 'contain',
      },
    },
  ]);
  const code = source
    .replace('durationSec, props', 'durationSec, props, width, height')
    .replace(
      'return [',
      'if(width!==540 || height!==960 || durationSec!==1) throw Error("画幅或时长错误"); return [',
    );
  const candidate = await propose({
    clipId: main.id,
    takeId: 'new',
    startTick: 0,
    durationTicks: 10,
    code,
  });
  expect(
    sounds(editor.previewCard(candidate.card.cardId).work).map((c) => c.range.startTick),
  ).toEqual([117_000, 164_400]);
  editor.command({ type: 'move_clip', clipId, trackId: 'overlay', startTick: 0 });
  expect(() => editor.review(candidate.card.cardId, 'accept')).toThrow('重新生成');
});

it('避开已定稿的音效所在区间，同一批重叠点击另建音轨，不绕过画面和点击定稿锁', async () => {
  const { repo, editor, propose } = fixture();
  const first = await propose();
  editor.review(first.card.cardId, 'accept');
  const target = repo.work.tracks.find((t) => t.kind === 'main')?.clips[0];
  const [sound] = sounds(repo.work);
  assert(target && sound);
  editor.command({ type: 'lock_clip', clipId: sound.id });
  const locked = await propose({ clipId: target.id, takeId: 'blocked' });
  expect(locked.card.status).toBe('blocked_by_lock');
  expect(() => editor.review(locked.card.cardId, 'accept')).toThrow(/定稿/);
  editor.review(locked.card.cardId, 'reject');
  editor.command({ type: 'lock_clip', clipId: target.id });
  await expect(propose({ clipId: target.id, takeId: 'locked' })).rejects.toThrow(/定稿/);
  await expect(propose()).rejects.toThrow(/定稿/);
  const overlay = await propose({
    trackId: 'overlay',
    code: source.replace('at: durationSec - 0.01', 'at: 0.22'),
  });
  const view = editor.previewCard(overlay.card.cardId).work;
  expect(view.tracks.find((t) => t.id === 'audio')?.clips).toEqual(sounds(repo.work));
  expect(view.tracks.filter((t) => t.kind === 'audio')).toHaveLength(3);
});

it('点击路径抛错时拒绝制卡，试跑 24 帧上限不截短音效事件表', async () => {
  const { editor, propose } = fixture();
  await expect(
    propose({
      code: 'export function pointerPath(){ throw Error("点击异常") } export function renderFrame(){return ""}',
    }),
  ).rejects.toThrow('点击异常');
  const code = `
    export function pointerPath() {
      return Array.from({length:30},(_,i)=>({at:i/10,target:'save',click:true}));
    }
    export function renderFrame(){return '<button data-lt-id="save">保存</button>'}`;
  const evaluate = vi.spyOn(runtime, 'evaluateHtmlCustomScene');
  try {
    const result = await propose({ code, durationTicks: 180_000 });
    expect(evaluate).toHaveBeenCalledTimes(24);
    expect(sounds(editor.previewCard(result.card.cardId).work)).toHaveLength(30);
  } finally {
    evaluate.mockRestore();
  }
});

it('返修未锁定片段时同名 takeId 自动顺延 -v2/-v3，不再丢弃已生成代码', async () => {
  const { editor, propose } = fixture();
  const first = await propose({ takeId: 't02-vector' });
  editor.review(first.card.cardId, 'accept');
  const clip = editor.repo.work.tracks.find((t) => t.kind === 'main')?.clips[0];
  assert(clip);
  const second = await propose({ clipId: clip.id, takeId: 't02-vector' });
  editor.review(second.card.cardId, 'accept');
  const third = await propose({ clipId: clip.id, takeId: 't02-vector' });
  editor.review(third.card.cardId, 'accept');
  const updated = editor.repo.work.tracks.find((t) => t.kind === 'main')?.clips[0];
  expect(updated?.takes.map((t) => t.id)).toEqual(['t02-vector', 't02-vector-v2', 't02-vector-v3']);
  expect(updated?.activeTakeId).toBe('t02-vector-v3');
});

it.each(['16:9', '9:16'] as const)(
  '提案按 %s 绝对采样帧检查字幕，复用同一份几何也不污染无字幕帧',
  async (aspect) => {
    const work = coreDomain.create('脚注', aspect);
    const voice = work.tracks.find((t) => t.kind === 'voice');
    assert(voice);
    voice.clips.push(
      ClipSchema.parse({
        id: 'speech',
        title: '旁白',
        range: { startTick: 120000, endTick: 132000 },
        activeTakeId: 'spoken',
        takes: [
          {
            id: 'spoken',
            label: '已采用',
            payload: { kind: 'narration', text: '旁白字幕', words: [] },
          },
        ],
      }),
    );
    const line = {
      x: aspect === '16:9' ? 940 : 500,
      y: aspect === '16:9' ? 980 : 1490,
      width: 90,
      height: 26,
      selector: 'div.footer-note',
      textIndex: 2,
      ancestors: [],
      clips: [],
    };
    const { propose } = fixture(work, {
      ...unavailableFrames,
      async measureHtml() {
        return { nodes: [], overflow: [], textBoxes: [line] };
      },
    });
    const code = `export default () => '<svg><text>矢量</text></svg>  <div class="footer-note">文档里的「实体」</div>'`;
    const result = await propose({ code });
    expect(result.diagnostics).toEqual([
      {
        code: 'text_occluded',
        message: expect.stringMatching(
          /片段 0\.5 秒.*div\.footer-note.*文档里的「实体」.*与底部字幕区重叠 26px.*上移/u,
        ),
      },
    ]);
    line.y = 180;
    expect((await propose({ code })).diagnostics).toBeUndefined();
  },
);

it('提案试跑检出首帧空屏与顶边贴边建议，不影响正常留白画面', async () => {
  const work = coreDomain.create('首帧与边距', '16:9');
  let callIndex = 0;
  const { propose } = fixture(work, {
    ...unavailableFrames,
    async measureHtml() {
      callIndex++;
      if (callIndex === 1) return { nodes: [], overflow: [], textBoxes: [] };
      return {
        nodes: [],
        overflow: [],
        textBoxes: [
          {
            x: 120,
            y: 6,
            width: 200,
            height: 28,
            selector: 'div.kicker',
            textIndex: 0,
            ancestors: [],
            clips: [],
          },
          {
            x: 120,
            y: 220,
            width: 300,
            height: 40,
            selector: 'h1',
            textIndex: 1,
            ancestors: [],
            clips: [],
          },
        ],
      };
    },
  });
  const code = `export default ({timeSec}) => timeSec === 0 ? '<div></div>' : '<div class="kicker">眉标</div><h1>正文标题</h1>'`;
  const result = await propose({ code });
  expect(result.diagnostics).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ code: 'empty_opening' }),
      expect.objectContaining({ code: 'edge_crowded' }),
    ]),
  );
});

it('竖屏交互界面主体缩成小壳时给出 sparse_frame 构图建议', async () => {
  const work = coreDomain.create('竖屏过空检查', '9:16');
  const { propose } = fixture(work, {
    ...unavailableFrames,
    async measureHtml() {
      return {
        nodes: [
          {
            id: 'btn1',
            x: 340,
            y: 620,
            width: 400,
            height: 80,
            ancestors: [],
            clips: [],
            scaleY: 1,
            singleChild: false,
            clientTop: 0,
            clientHeight: 80,
            scrollHeight: 80,
          },
          {
            id: 'btn2',
            x: 340,
            y: 740,
            width: 400,
            height: 80,
            ancestors: [],
            clips: [],
            scaleY: 1,
            singleChild: false,
            clientTop: 0,
            clientHeight: 80,
            scrollHeight: 80,
          },
        ],
        overflow: [],
        textBoxes: [
          {
            x: 350,
            y: 520,
            width: 360,
            height: 44,
            selector: 'div.title',
            textIndex: 0,
            ancestors: [],
            clips: [],
          },
        ],
      };
    },
  });
  const code = `export default () => '<div class="title">设置</div><button data-lt-id="btn1">一</button><button data-lt-id="btn2">二</button>'`;
  const result = await propose({ code });
  expect(result.diagnostics).toEqual(
    expect.arrayContaining([expect.objectContaining({ code: 'sparse_frame' })]),
  );
});

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AutoEditBranches,
  DIRECTOR_PACK_CATALOG,
  DirectorPackSchema,
  SCENE_TEMPLATE_CATALOG,
  TICKS_PER_SECOND,
} from '@linetest/contracts';
import { compileCustomSceneModule } from '@linetest/scene-runtime';
import { transpileCustomSceneSource } from '../../infra/media/custom-scene-compiler.js';
import { JobQueue } from '../../infra/job-queue.js';
import { coreDomain } from '../../infra/ports.js';
import { buildSceneTemplate } from '../../domains/templates/stage/scene-templates.js';
import { SessionLog } from '../../domains/work/storage/session-log.js';
import { videoTool } from '../video-tools/video-tools.js';
import { WorkEditor } from '../../domains/work/editor/work-editor.js';
import { WorkRepository } from '../../domains/work/storage/work-repository.js';

const tempDirs: string[] = [];
const repos: WorkRepository[] = [];

function createTempWork() {
  const dir = mkdtempSync(join(tmpdir(), 'linetest-p3-packs-'));
  tempDirs.push(dir);
  const work = coreDomain.create('P3 风格套件测试', '16:9');
  const repo = WorkRepository.create(dir, work);
  repos.push(repo);
  const log = new SessionLog(repo.index, () => {});
  const editor = new WorkEditor(repo, log, coreDomain, () => {});
  const queue = new JobQueue();
  return { dir, repo, editor, queue };
}

const dummyInspector = {
  inspect: vi.fn(),
};

afterEach(() => {
  while (repos.length) repos.pop()?.close();
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('阶段 P3：标准化导演风格套件、新动效模板与一键分镜粗剪', () => {
  it('内置 4 套导演风格套件均满足标准契约，推荐模板均已登记', () => {
    expect(DIRECTOR_PACK_CATALOG).toHaveLength(4);
    const knownTemplates = new Set<string>(SCENE_TEMPLATE_CATALOG.map((item) => item.id));
    for (const pack of DIRECTOR_PACK_CATALOG) {
      expect(DirectorPackSchema.parse(pack)).toEqual(pack);
      for (const tplId of pack.recommendedTemplates) {
        expect(knownTemplates.has(tplId)).toBe(true);
      }
    }
  });

  it('3 套新增矢量图标 Canvas 2D 模板支持参数合并且通过沙箱编译', () => {
    for (const id of [
      'canvas_chapter_title',
      'canvas_metric_hero',
      'canvas_flow_pipeline',
    ] as const) {
      const built = buildSceneTemplate(id, { title: '自定义标题', icon: 'cpu' });
      expect(built.meta.runtime).toBe('canvas2d');
      expect(built.defaultProps.title).toBe('自定义标题');
      const transpiled = transpileCustomSceneSource(built.code, `scenes/${id}.ts`, 'canvas2d');
      const mod = compileCustomSceneModule(transpiled, 'canvas2d');
      expect(typeof mod.renderFrame).toBe('function');
    }
  });

  it('propose_auto_edit(storyboard_draft) 兼容旧版 packId，同时支持统一 styleKitId/blueprintId 与多层 overlays', async () => {
    const { dir, editor, queue } = createTempWork();

    const draft = (await videoTool({
      editor,
      queue,
      frames: dummyInspector,
      name: 'propose_auto_edit',
      input: {
        kind: 'storyboard_draft',
        summary: '生成三幕深空科技科普粗剪',
        packId: 'tech_explainer_scifi',
        includeBgm: true,
        scenes: [
          {
            title: '片头钩子',
            durationSec: 3,
            narration: '为什么 **大模型推理** 总卡在显存带宽？',
            secondaryNarration: 'Why is LLM inference memory-bandwidth bound?',
            visual: {
              kind: 'template',
              templateId: 'canvas_chapter_title',
              props: { eyebrow: 'AI 底层原理', title: '显存带宽瓶颈', icon: 'gpu' },
            },
          },
          {
            title: '四步架构拆解',
            durationSec: 4,
            narration: '每次解码都要把权重从 **HBM 显存** 重新搬进芯片。',
            visual: {
              kind: 'template',
              templateId: 'canvas_flow_pipeline',
              props: {
                title: '推理搬运链路',
                nodes: [
                  { label: 'HBM 显存', icon: 'database' },
                  { label: '内存总线', icon: 'bolt' },
                  { label: 'L2 缓存', icon: 'memory' },
                  { label: '计算核心', icon: 'gpu' },
                ],
              },
            },
          },
          {
            title: '核心结论',
            durationSec: 3,
            narration: '带宽跟不上，算力就得等。',
            visual: {
              kind: 'primitive',
              scene: {
                kind: 'primitive_scene',
                objects: [
                  {
                    id: 'summary-card',
                    kind: 'callout_card',
                    title: '核心结论',
                    body: '显存带宽决定单条解码节拍。',
                  },
                ],
                actions: [],
              },
            },
          },
        ],
      },
      request: new AbortController().signal,
    })) as ReturnType<typeof AutoEditBranches.storyboard_draft.output.parse>;

    expect(draft.styleKitId).toBe('style_deep_space');
    expect(draft.packId).toBe('tech_explainer_scifi');
    expect(draft.card.status).toBe('pending');
    expect(draft.createdMainClipIds).toHaveLength(3);
    expect(draft.createdVoiceClipIds).toHaveLength(3);
    expect(draft.stagingScenePaths).toHaveLength(2);
    expect(draft.totalDurationTicks).toBe(10 * TICKS_PER_SECOND);
    for (const staged of draft.stagingScenePaths) {
      expect(existsSync(join(dir, staged))).toBe(true);
    }

    // 接受粗剪卡：主题、3 幕主画、3 条旁白、2 处轮换转场与循环底乐一次性生效。
    editor.review(draft.card.cardId, 'accept');
    const updated = editor.repo.work;
    expect(updated.visualTheme.presetId).toBe('cyber_dark');
    expect(updated.templateContext?.styleKitId).toBe('style_deep_space');
    expect(updated.audioMix?.duckingEnabled).toBe(true);
    expect(updated.tracks.find((t) => t.kind === 'main')?.clips).toHaveLength(3);
    expect(updated.tracks.find((t) => t.kind === 'voice')?.clips).toHaveLength(3);
    expect(updated.tracks.find((t) => t.kind === 'audio')?.clips).toHaveLength(1);
    expect(updated.transitions).toHaveLength(2);
    expect(new Set(updated.transitions.map((t) => t.kind)).size).toBe(2);

    // 再次调用：使用统一 styleKitId + blueprintId + HTML 主画 + 透明口播叠层。
    const appended = (await videoTool({
      editor,
      queue,
      frames: dummyInspector,
      name: 'propose_auto_edit',
      input: {
        kind: 'storyboard_draft',
        summary: '追加竖屏多层口播幕',
        styleKitId: 'style_neon_pulse',
        blueprintId: 'bp_talking_short_punch',
        aspectRatio: '9:16',
        includeBgm: false,
        scenes: [
          {
            title: '观点纠偏',
            durationSec: 4,
            visual: {
              kind: 'template',
              templateId: 'html_kinetic_headline',
              props: {
                lines: ['先做对结构', '再打磨细节'],
                strikeLine: '堆砌无用特效',
              },
            },
            overlays: [
              {
                templateId: 'html_talking_lower_third',
                props: { name: '林舟', role: '架构师', placement: 'bottom_left' },
                durationSec: 3,
              },
            ],
          },
        ],
      },
      request: new AbortController().signal,
    })) as ReturnType<typeof AutoEditBranches.storyboard_draft.output.parse>;

    expect(appended.styleKitId).toBe('style_neon_pulse');
    expect(appended.blueprintId).toBe('bp_talking_short_punch');
    expect(appended.createdOverlayClipIds).toHaveLength(1);
    expect(appended.totalDurationTicks).toBe(14 * TICKS_PER_SECOND);
    editor.review(appended.card.cardId, 'accept');
    expect(editor.repo.work.aspectRatio).toBe('9:16');
    expect(editor.repo.work.templateContext).toEqual({
      styleKitId: 'style_neon_pulse',
      blueprintId: 'bp_talking_short_punch',
    });
    expect(editor.repo.work.tracks.find((t) => t.kind === 'main')?.clips).toHaveLength(4);
    expect(editor.repo.work.tracks.find((t) => t.kind === 'overlay')?.clips).toHaveLength(1);
  });
});

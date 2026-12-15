import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkDocumentSchema } from '@linetest/contracts';
import { ingestAsset } from '../../media/ingest/asset-ingest.js';
import { JobQueue } from '../../../infra/job-queue.js';
import { prepareOffscreenFrames } from '../../export/offscreen-renderer.js';
import { coreDomain, type FrameInspectorPort } from '../../../infra/ports.js';
import { SessionLog } from '../../work/storage/session-log.js';
import { videoTool } from '../../../agent/video-tools/video-tools.js';
import { WorkEditor } from '../../work/editor/work-editor.js';
import { WorkRepository } from '../../work/storage/work-repository.js';

const dirs: string[] = [];
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'linetest-surface-runtime-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('Canvas 2D / Three.js 可编程表面全链路（提案、3D 资产入库与离屏导出）', () => {
  it('propose_custom_scene 支持 runtime="three"、调用冒烟校验、转正落盘，并在离屏导出时加载 3D 模型与光栅化表面', async () => {
    const dir = tempDir();
    const work = coreDomain.create('Three.js 测试作品', '16:9');
    const repo = WorkRepository.create(dir, work);
    const log = new SessionLog(repo.index, () => {});
    const editor = new WorkEditor(repo, log, coreDomain, () => {});
    const queue = new JobQueue();
    const controller = new AbortController();

    // 1. 导入 .glb 3D 模型到作品 assets/，正确登记为 model_3d 且不误报缺少轨道。
    const glbFile = join(dir, 'assets', 'chip.glb');
    writeFileSync(glbFile, Buffer.from('glTF\x02\x00\x00\x00\x0c\x00\x00\x00'));
    const { commands: ingestCmds } = await ingestAsset(dir, repo.work, glbFile, {
      type: 'import_asset',
      insertAtTick: 0,
    });
    expect(ingestCmds).toHaveLength(1);
    expect(ingestCmds[0]?.type).toBe('register_asset');
    editor.command(ingestCmds);
    const modelAsset = repo.work.assets.find((a) => a.kind === 'model_3d');
    expect(modelAsset?.kind).toBe('model_3d');
    expect(modelAsset?.location).toEqual({ kind: 'archived', path: 'assets/chip.glb' });
    if (!modelAsset) throw new Error('expected model asset');

    // 2. propose_custom_scene 提交 Three.js 场景，触发冒烟校验并在接受后转正保留 runtime="three"。
    const smokeSpy = vi.fn(async () => {});
    const framesPort: FrameInspectorPort = {
      async inspect() {
        return { frames: [] };
      },
      smokeRenderSurface: smokeSpy,
    };

    const res = (await videoTool({
      editor,
      queue,
      frames: framesPort,
      name: 'propose_custom_scene',
      input: {
        summary: '添加 3D 芯片展示镜头',
        clipTitle: '3D 芯片镜头',
        durationTicks: 120_000,
        takeId: 'three-take-1',
        label: '3D 镜头 v1',
        fileName: 'chip-stage.ts',
        runtime: 'three',
        code: `
          export async function setup(env: any) {
            const { THREE, scene, assets, props } = env;
            const geo = new THREE.BoxGeometry(1, 1, 1);
            const mat = new THREE.MeshStandardMaterial({ color: 0x38bdf8 });
            const cube = new THREE.Mesh(geo, mat);
            scene.add(cube);
            return { cube, assetId: props.modelId, hasLoader: typeof assets.loadGltf === 'function' };
          }
          export function renderFrame(ctx: any, state: any) {
            state.cube.rotation.y = ctx.progress * Math.PI * 2;
            ctx.render();
          }
        `,
        props: { modelId: modelAsset.id },
      },
      request: controller.signal,
    })) as unknown as { stagingPath: string; card: { cardId: string; status: string } };

    expect(smokeSpy).toHaveBeenCalledTimes(1);
    expect(res.stagingPath).toBe('scenes/.staging/chip-stage.ts');
    editor.review(res.card.cardId, 'accept');

    const saved = WorkDocumentSchema.parse(repo.work);
    const mainClip = saved.tracks.find((t) => t.kind === 'main')?.clips[0];
    const activeTake = mainClip?.takes.find((t) => t.id === mainClip.activeTakeId);
    expect(activeTake?.payload).toMatchObject({
      kind: 'custom_scene',
      path: 'scenes/chip-stage.ts',
      runtime: 'three',
    });

    // 3. 离屏帧准备与导出：仅上传一次 .glb 素材，逐帧调用 renderSurfaceFrame 并将 PNG 嵌入成片 HTML。
    const scenes = await prepareOffscreenFrames(
      saved,
      { aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 },
      controller.signal,
      { directory: dir, allowExternal: false },
    );
    const loadedAssets: string[] = [];
    const renderedFrames: number[] = [];
    const fakePng = 'data:image/png;base64,iVBORw0KGgo=';
    const mockCallPage = async (method: string, ...args: unknown[]) => {
      if (method === 'loadSurfaceAsset') {
        loadedAssets.push(String(args[0]));
        return undefined;
      }
      if (method === 'renderSurfaceFrame') {
        const surface = args[0] as { localFrame: number };
        renderedFrames.push(surface.localFrame);
        return fakePng;
      }
      throw new Error('unexpected callPage method: ' + method);
    };

    const f0 = await scenes.at(0, 'export', mockCallPage as never);
    const f10 = await scenes.at(10, 'export', mockCallPage as never);
    expect(loadedAssets).toEqual([modelAsset.id]);
    expect(renderedFrames).toEqual([0, 10]);
    expect(f0.html).toContain('data-surface-runtime="three"');
    expect(f0.html).toContain(`href="${fakePng}"`);
    expect(f10.html).toContain(`href="${fakePng}"`);

    queue.close();
    repo.close();
  });
});

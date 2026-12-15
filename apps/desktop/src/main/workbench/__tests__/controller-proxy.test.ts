import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  AssetRecordSchema,
  ClipSchema,
  EditProposalSchema,
  TICKS_PER_SECOND,
  type AssetRecord,
  type VideoProxyIndex,
  type VideoProxyState,
} from '@linetest/contracts';
import type {
  EnsureVideoProxyOptions,
  VideoProxyResult,
} from '../../domains/media/ingest/proxy-manager.js';
import { WorkEditor } from '../../domains/work/editor/work-editor.js';
import { AppConfigStore } from '../../infra/config/config-store.js';
import { coreDomain } from '../../infra/ports.js';
import { applyFixture, currentWork } from '../../__tests__/fixtures/media-fixtures.js';
import { WorkbenchHostController } from '../workbench-controller.js';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

it('打开和导入视频时串行补生成代理并广播 pending→ready/unavailable，切换作品时取消队列', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-proxy-snap-')));
  const workDir = join(root, 'work');
  const otherDir = join(root, 'other');
  const config = new AppConfigStore(join(root, 'cfg'));

  const gates: Array<{
    assetId: string;
    signal: AbortSignal | undefined;
    resolve: (result: VideoProxyResult) => void;
  }> = [];
  const ensureVideoProxy = vi.fn(
    (directory: string, asset: AssetRecord, options?: EnsureVideoProxyOptions) =>
      new Promise<VideoProxyResult>((resolve) => {
        gates.push({ assetId: asset.id, signal: options?.signal, resolve });
        void directory;
      }),
  );

  const host = new WorkbenchHostController({ config, ensureVideoProxy });
  const observed: Record<string, VideoProxyState>[] = [];
  const unsubscribe = host.subscribe((snap) => observed.push({ ...snap.videoProxies }));
  try {
    // 1. 先创建作品并登记两个视频，关闭后再打开以验证“打开作品自动后台串行补生成”。
    await host.dispatch({ type: 'create_work', title: '代理快照测试', directory: workDir });
    mkdirSync(join(workDir, 'assets'), { recursive: true });
    writeFileSync(join(workDir, 'assets/a.mp4'), 'video-a');
    writeFileSync(join(workDir, 'assets/b.mp4'), 'video-b');
    const vidA = AssetRecordSchema.parse({
      id: 'vid-a',
      kind: 'video',
      sha256: sha('video-a'),
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/a.mp4' },
    });
    const vidB = AssetRecordSchema.parse({
      id: 'vid-b',
      kind: 'video',
      sha256: sha('video-b'),
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/b.mp4' },
    });
    applyFixture(host, [
      { type: 'register_asset', asset: vidA },
      { type: 'register_asset', asset: vidB },
    ]);
    await host.dispatch({ type: 'close_work' });
    observed.length = 0;
    gates.length = 0;

    await host.dispatch({ type: 'open_work', directory: workDir });
    // 打开不阻塞，初始快照两项均为 pending，且后台串行只启动第一个视频。
    expect(host.getSnapshot().videoProxies).toEqual({
      'vid-a': { status: 'pending', sourceSha256: vidA.sha256 },
      'vid-b': { status: 'pending', sourceSha256: vidB.sha256 },
    });
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    expect(gates[0]?.assetId).toBe('vid-a');

    // 第一个完成为 ready -> 触发广播 -> 才启动第二个。
    const indexA: VideoProxyIndex = {
      version: 2,
      sourceSha256: vidA.sha256,
      proxySizeBytes: 123,
      sourceWidthPx: 1920,
      sourceHeightPx: 1080,
      ticksPerSecond: TICKS_PER_SECOND,
      sourceFrameTicks: [0, 2000, 4000],
    };
    gates[0]?.resolve({
      status: 'ready',
      proxyPath: join(workDir, '.linetest/proxies/a.720p.mp4'),
      indexPath: join(workDir, '.linetest/proxies/a.index.json'),
      index: indexA,
      reused: false,
    });
    await vi.waitFor(() => expect(host.getSnapshot().videoProxies['vid-a']?.status).toBe('ready'));
    expect(host.getSnapshot().videoProxies['vid-a']).toEqual({
      status: 'ready',
      sourceSha256: vidA.sha256,
      sourceWidthPx: 1920,
      sourceHeightPx: 1080,
      frameCount: 3,
    });
    await expect(host.readVideoProxyIndex('vid-a')).resolves.toEqual(indexA);

    // 第二个启动并变为 unavailable -> 触发广播，读索引被拒绝。
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    expect(gates[1]?.assetId).toBe('vid-b');
    gates[1]?.resolve({ status: 'unavailable', reason: '未找到合规的 LGPL FFmpeg' });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-b']?.status).toBe('unavailable'),
    );
    await expect(host.readVideoProxyIndex('vid-b')).rejects.toThrow('尚未就绪');
    expect(observed.some((snap) => snap['vid-a']?.status === 'pending')).toBe(true);
    expect(observed.some((snap) => snap['vid-a']?.status === 'ready')).toBe(true);
    expect(observed.some((snap) => snap['vid-b']?.status === 'unavailable')).toBe(true);

    // 2. 导入新视频时先广播 pending，切换作品时中止在途任务且不污染新作品。
    const importedPath = join(root, 'imported.mp4');
    writeFileSync(importedPath, 'video-c');
    await host.dispatch({ type: 'import_asset', filePath: importedPath });
    const vidC = currentWork(host).assets.find((item) => item.sha256 === sha('video-c'));
    if (!vidC) throw new Error('未登记导入视频');
    expect(host.getSnapshot().videoProxies[vidC.id]).toEqual({
      status: 'pending',
      sourceSha256: vidC.sha256,
    });
    await vi.waitFor(() => expect(gates).toHaveLength(3));
    const gateC = gates[2];
    expect(gateC?.signal?.aborted).toBe(false);

    await host.dispatch({ type: 'create_work', title: '新作品', directory: otherDir });
    expect(gateC?.signal?.aborted).toBe(true);
    gateC?.resolve({
      status: 'ready',
      proxyPath: join(workDir, '.linetest/proxies/c.720p.mp4'),
      indexPath: join(workDir, '.linetest/proxies/c.index.json'),
      index: { ...indexA, sourceSha256: vidC.sha256 },
      reused: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(host.getSnapshot().videoProxies).toEqual({});
  } finally {
    unsubscribe();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('代理状态对账覆盖撤销重做、runProxy 异常收敛、撤销 update_asset 与修改 FFmpeg 路径重试', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-proxy-reconcile-')));
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));

  const gates: Array<{
    assetId: string;
    sha256: string;
    ffmpegPath: string | undefined;
    resolve: (result: VideoProxyResult) => void;
    reject: (error: unknown) => void;
  }> = [];
  const ensureVideoProxy = vi.fn(
    (_directory: string, asset: AssetRecord, options?: EnsureVideoProxyOptions) =>
      new Promise<VideoProxyResult>((resolve, reject) => {
        gates.push({
          assetId: asset.id,
          sha256: asset.sha256,
          ffmpegPath: options?.ffmpegPath,
          resolve,
          reject,
        });
      }),
  );

  const host = new WorkbenchHostController({ config, ensureVideoProxy });
  try {
    await host.dispatch({ type: 'create_work', title: '代理对账测试', directory: workDir });
    const fileX = join(root, 'x.mp4');
    const fileY = join(root, 'y.mp4');
    writeFileSync(fileX, 'video-x');
    writeFileSync(fileY, 'video-y');

    // 1. 导入 X、导入 Y、撤销 Y、等待队列、重做 Y -> Y 最终进入 ready，绝不卡在 pending
    await host.dispatch({ type: 'import_asset', filePath: fileX });
    await host.dispatch({ type: 'import_asset', filePath: fileY });
    const assetX = currentWork(host).assets.find((item) => item.sha256 === sha('video-x'));
    const assetY = currentWork(host).assets.find((item) => item.sha256 === sha('video-y'));
    if (!assetX || !assetY) throw new Error('未登记导入视频 X/Y');

    await vi.waitFor(() => expect(gates).toHaveLength(1));
    expect(gates[0]?.assetId).toBe(assetX.id);

    await host.dispatch({ type: 'undo' });
    expect(host.getSnapshot().videoProxies[assetY.id]).toBeUndefined();

    // 放行 X，队列继续处理（原 Y 任务因素材不存在而提前退出，不会启动 ensureVideoProxy）
    gates[0]?.resolve({
      status: 'ready',
      proxyPath: join(workDir, '.linetest/proxies/x.720p.mp4'),
      indexPath: join(workDir, '.linetest/proxies/x.index.json'),
      index: {
        version: 2,
        sourceSha256: assetX.sha256,
        proxySizeBytes: 64,
        sourceWidthPx: 1920,
        sourceHeightPx: 1080,
        ticksPerSecond: TICKS_PER_SECOND,
        sourceFrameTicks: [0, 2000],
      },
      reused: false,
    });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies[assetX.id]?.status).toBe('ready'),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(gates).toHaveLength(1);

    // 重做 Y -> 对账将 Y 重新入队，最终变为 ready
    await host.dispatch({ type: 'redo' });
    expect(host.getSnapshot().videoProxies[assetY.id]).toEqual({
      status: 'pending',
      sourceSha256: assetY.sha256,
    });
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    expect(gates[1]?.assetId).toBe(assetY.id);
    gates[1]?.resolve({
      status: 'ready',
      proxyPath: join(workDir, '.linetest/proxies/y.720p.mp4'),
      indexPath: join(workDir, '.linetest/proxies/y.index.json'),
      index: {
        version: 2,
        sourceSha256: assetY.sha256,
        proxySizeBytes: 64,
        sourceWidthPx: 1280,
        sourceHeightPx: 720,
        ticksPerSecond: TICKS_PER_SECOND,
        sourceFrameTicks: [0, 2000],
      },
      reused: false,
    });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies[assetY.id]?.status).toBe('ready'),
    );

    // 2. update_asset 更换 sha256 后 runProxy 抛错（含本机路径）-> 条目变为 failed 且原因不含路径；
    //    随后撤销 update_asset 回到旧 sha256 -> 对账重新入队
    const updatedSha = sha('video-y-v2');
    applyFixture(host, { type: 'update_asset', asset: { ...assetY, sha256: updatedSha } });
    await vi.waitFor(() => expect(gates).toHaveLength(3));
    expect(gates[2]?.sha256).toBe(updatedSha);
    gates[2]?.reject(new Error(`编码崩溃: ${workDir}/secret.mp4`));
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies[assetY.id]?.status).toBe('failed'),
    );
    const failedState = host.getSnapshot().videoProxies[assetY.id];
    if (failedState?.status !== 'failed') throw new Error('预期 failed 状态');
    expect(failedState.reason).not.toContain(workDir);
    expect(failedState.reason).not.toMatch(/[/\\]/);

    // 撤销 update_asset，Y 的 sha256 回到旧值 -> 对账重新入队
    await host.dispatch({ type: 'undo' });
    await vi.waitFor(() => expect(gates).toHaveLength(4));
    expect(gates[3]?.assetId).toBe(assetY.id);
    expect(gates[3]?.sha256).toBe(assetY.sha256);
    gates[3]?.resolve({ status: 'unavailable', reason: '未找到合规的 LGPL FFmpeg' });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies[assetY.id]?.status).toBe('unavailable'),
    );

    // 3. 修改 FFmpeg 路径后，unavailable 条目被清理并自动重新入队
    await host.dispatch({ type: 'set_ffmpeg_path', path: '/opt/lgpl/ffmpeg' });
    expect(host.getSnapshot().videoProxies[assetY.id]?.status).toBe('pending');
    await vi.waitFor(() => expect(gates).toHaveLength(5));
    expect(gates[4]?.assetId).toBe(assetY.id);
    expect(gates[4]?.ffmpegPath).toBe('/opt/lgpl/ffmpeg');
    gates[4]?.resolve({
      status: 'ready',
      proxyPath: join(workDir, '.linetest/proxies/y.720p.mp4'),
      indexPath: join(workDir, '.linetest/proxies/y.index.json'),
      index: {
        version: 2,
        sourceSha256: assetY.sha256,
        proxySizeBytes: 64,
        sourceWidthPx: 1280,
        sourceHeightPx: 720,
        ticksPerSecond: TICKS_PER_SECOND,
        sourceFrameTicks: [0, 2000],
      },
      reused: false,
    });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies[assetY.id]?.status).toBe('ready'),
    );
  } finally {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('WorkEditor 构造期间同步触发 onEditorChanged 不抛 ReferenceError，且非试看状态对账不多调 editor.view', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-editor-tdz-')));
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  let callbackInvokedInCtor = false;
  let createdViewSpy: ReturnType<typeof vi.spyOn> | undefined;

  const host = new WorkbenchHostController({
    config,
    ensureVideoProxy: async () => ({ status: 'unavailable', reason: '无 FFmpeg' }),
    createWorkEditor: (...args) => {
      // 在 WorkEditor 实例赋值回外层变量之前同步触发 onEditorChanged，验证无暂时性死区 ReferenceError。
      const onChanged = 'repo' in args[0] ? args[0].changed : args[3];
      onChanged?.();
      callbackInvokedInCtor = true;
      const instance = new WorkEditor(...args);
      createdViewSpy = vi.spyOn(instance, 'view');
      return instance;
    },
  });

  try {
    await host.dispatch({
      type: 'create_work',
      title: '构造回调与对账开销测试',
      directory: workDir,
    });
    expect(callbackInvokedInCtor).toBe(true);
    expect(host.getSnapshot().view.status).toBe('base');

    // 非试看状态下通过登记素材触发对账（不订阅快照广播），不应额外调用 editor.view()
    if (!createdViewSpy) throw new Error('未捕获 WorkEditor.view spy');
    createdViewSpy.mockClear();
    const asset = AssetRecordSchema.parse({
      id: 'vid-no-view',
      kind: 'video',
      sha256: sha('no-view'),
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/no-view.mp4' },
    });
    applyFixture(host, { type: 'register_asset', asset });
    expect(createdViewSpy).toHaveBeenCalledTimes(0);

    // 单独调用一次 getSnapshot 只调用 1 次 editor.view()（不再被 videoProxiesSnapshot 二次调用）
    host.getSnapshot();
    expect(createdViewSpy).toHaveBeenCalledTimes(1);
  } finally {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('入队后修改 FFmpeg 路径使已排队任务采用新路径；撤销重做与试看反复切换不重复入队', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-proxy-n9-n10-')));
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));

  const gates: Array<{
    assetId: string;
    ffmpegPath: string | undefined;
    resolve: (result: VideoProxyResult) => void;
  }> = [];
  const ensureVideoProxy = vi.fn(
    (_dir: string, asset: AssetRecord, options?: EnsureVideoProxyOptions) =>
      new Promise<VideoProxyResult>((resolve) => {
        gates.push({ assetId: asset.id, ffmpegPath: options?.ffmpegPath, resolve });
      }),
  );

  const previewVid = AssetRecordSchema.parse({
    id: 'vid-preview-only',
    kind: 'video',
    sha256: sha('video-preview-only'),
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/preview.mp4' },
  });
  // 模拟类似配音草稿的试看投影：仅在投影包含该待审视频片段的修改卡时将其注入试看 work.assets。
  const domainWithPreviewVideo = {
    ...coreDomain,
    propose: (
      work: Parameters<typeof coreDomain.propose>[0],
      proposal: Parameters<typeof coreDomain.propose>[1],
    ) => {
      const hasPreviewClip = proposal.commands.some(
        (cmd) =>
          cmd.type === 'add_clip' &&
          cmd.clip.takes.some(
            (take) => take.payload.kind === 'media' && take.payload.assetId === previewVid.id,
          ),
      );
      const nextWork =
        hasPreviewClip && !work.assets.some((a) => a.id === previewVid.id)
          ? { ...work, assets: [...work.assets, previewVid] }
          : work;
      return coreDomain.propose(nextWork, proposal);
    },
    apply: (
      work: Parameters<typeof coreDomain.apply>[0],
      commands: Parameters<typeof coreDomain.apply>[1],
      options?: Parameters<typeof coreDomain.apply>[2],
    ) => {
      const hasPreviewClip = commands.some(
        (cmd) =>
          cmd.type === 'add_clip' &&
          cmd.clip.takes.some(
            (take) => take.payload.kind === 'media' && take.payload.assetId === previewVid.id,
          ),
      );
      const nextWork =
        hasPreviewClip && !work.assets.some((a) => a.id === previewVid.id)
          ? { ...work, assets: [...work.assets, previewVid] }
          : work;
      return coreDomain.apply(nextWork, commands, options);
    },
  };

  let editorRef: WorkEditor | undefined;
  const host = new WorkbenchHostController({
    config,
    domain: domainWithPreviewVideo,
    ensureVideoProxy,
    createWorkEditor: (...args) => {
      editorRef = new WorkEditor(...args);
      return editorRef;
    },
  });

  const makeReady = (assetId: string, sourceSha256: string): VideoProxyResult => ({
    status: 'ready',
    proxyPath: join(workDir, `.linetest/proxies/${assetId}.720p.mp4`),
    indexPath: join(workDir, `.linetest/proxies/${assetId}.index.json`),
    index: {
      version: 2,
      sourceSha256,
      proxySizeBytes: 128,
      sourceWidthPx: 1920,
      sourceHeightPx: 1080,
      ticksPerSecond: TICKS_PER_SECOND,
      sourceFrameTicks: [0, 2000],
    },
    reused: false,
  });

  try {
    await host.dispatch({ type: 'create_work', title: 'N9 与 N10 测试', directory: workDir });
    const vidA = AssetRecordSchema.parse({
      id: 'vid-a',
      kind: 'video',
      sha256: sha('video-a'),
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/a.mp4' },
    });
    const vidB = AssetRecordSchema.parse({
      id: 'vid-b',
      kind: 'video',
      sha256: sha('video-b'),
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/b.mp4' },
    });

    // 1. N9：A 与 B 先后入队，A 执行期间修改 FFmpeg 路径 -> B 开始执行时使用新路径
    applyFixture(host, { type: 'register_asset', asset: vidA });
    applyFixture(host, { type: 'register_asset', asset: vidB });
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    expect(gates[0]?.assetId).toBe('vid-a');
    expect(gates[0]?.ffmpegPath).toBeUndefined();

    await host.dispatch({ type: 'set_ffmpeg_path', path: '/custom/lgpl/ffmpeg-v2' });
    gates[0]?.resolve(makeReady('vid-a', vidA.sha256));
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    expect(gates[1]?.assetId).toBe('vid-b');
    expect(gates[1]?.ffmpegPath).toBe('/custom/lgpl/ffmpeg-v2');
    gates[1]?.resolve(makeReady('vid-b', vidB.sha256));
    await vi.waitFor(() => expect(host.getSnapshot().videoProxies['vid-b']?.status).toBe('ready'));

    // 2. N10（撤销再重做）：B 已就绪 -> 撤销 B（快照不输出 B）-> 重做 B（直接复用原 ready 条目，不重复入队）
    await host.dispatch({ type: 'undo' });
    expect(host.getSnapshot().videoProxies['vid-b']).toBeUndefined();
    await host.dispatch({ type: 'redo' });
    expect(host.getSnapshot().videoProxies['vid-b']?.status).toBe('ready');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ensureVideoProxy).toHaveBeenCalledTimes(2);

    // 3. N10（试看结束后再次试看同一修改卡中的视频素材）：仅首次试看入队，再次试看不重复入队
    if (!editorRef) throw new Error('未捕获 WorkEditor');
    const mainTrack = currentWork(host).tracks.find((t) => t.kind === 'main');
    if (!mainTrack) throw new Error('缺少主画面轨道');
    const card = editorRef.propose(
      EditProposalSchema.parse({
        summary: '添加待审视频片段',
        commands: [
          {
            type: 'add_clip',
            trackId: mainTrack.id,
            clip: ClipSchema.parse({
              id: 'clip-preview-vid',
              title: '待审视频',
              range: { startTick: 0, endTick: 60_000 },
              activeTakeId: 't1',
              takes: [
                {
                  id: 't1',
                  label: '原件',
                  payload: { kind: 'media', assetId: previewVid.id, stream: 'visual' },
                },
              ],
            }),
          },
        ],
      }),
      { requireReview: true },
    );
    // 未试看前不入队
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ensureVideoProxy).toHaveBeenCalledTimes(2);

    // 首次试看 -> 入队生成代理并就绪
    await host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'preview' });
    await vi.waitFor(() => expect(gates).toHaveLength(3));
    expect(gates[2]?.assetId).toBe('vid-preview-only');
    gates[2]?.resolve(makeReady('vid-preview-only', previewVid.sha256));
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-preview-only']?.status).toBe('ready'),
    );

    // 结束试看 -> 快照不再输出待审视频，但内部保留条目
    await host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'end_preview' });
    expect(host.getSnapshot().videoProxies['vid-preview-only']).toBeUndefined();

    // 再次试看同一卡 -> 立刻为 ready 且不再重复调用 ensureVideoProxy
    await host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'preview' });
    expect(host.getSnapshot().videoProxies['vid-preview-only']?.status).toBe('ready');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ensureVideoProxy).toHaveBeenCalledTimes(3);
  } finally {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

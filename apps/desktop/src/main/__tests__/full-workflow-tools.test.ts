import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { VideoToolSchemas } from '@linetest/contracts';
import { AppConfigStore } from '../config-store.js';
import { JobQueue } from '../job-queue.js';
import { coreDomain, unavailableFrames } from '../ports.js';
import { SessionLog } from '../session-log.js';
import { videoTool, type VideoToolServices } from '../video-tools.js';
import { WorkEditor } from '../work-editor.js';
import { WorkRepository } from '../work-repository.js';
import { WorkbenchHostController } from '../workbench-controller.js';
import { preparePiSession } from '../pi-session.js';
import { withNarrationDrafts } from '../tts-service.js';

function pcmWav(seconds: number, sampleRate = 44_100): Uint8Array {
  const frames = Math.round(seconds * sampleRate);
  const dataSize = frames * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  return new Uint8Array(buf);
}

it('全流程 MCP 工具：查规范、建轨、写自定义画面、合成配音修改卡、预检、导出字幕与成片', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-full-flow-')));
  const dir = join(root, 'work');
  const repo = WorkRepository.create(dir, coreDomain.create('全流程演示', '16:9'));
  const log = new SessionLog(repo.index, () => {});
  const editor = new WorkEditor(
    repo,
    log,
    withNarrationDrafts(coreDomain, repo.directory),
    () => {},
  );
  const queue = new JobQueue();
  const controller = new AbortController();
  const synthCalls: string[] = [];
  const exportedPaths: string[] = [];

  const services: VideoToolServices = {
    speechEngine: () => ({ provider: 'mcp_speech', label: '本地 MCP 语音', configured: true }),
    speechSynthesizer: () => async (text) => {
      synthCalls.push(text);
      return pcmWav(2);
    },
    defaultVoiceKey: () => 'mcp_speech',
    exportWork: async (_work, _preset, outputPath) => {
      const target = outputPath ?? join(dir, 'exports', 'out.mp4');
      writeFileSync(target, Buffer.from('fake-mp4'));
      exportedPaths.push(target);
      return target;
    },
  };

  try {
    const skills = await videoTool(
      editor,
      queue,
      unavailableFrames,
      'read_skill',
      {},
      controller.signal,
      services,
    );
    expect(skills).toMatchObject({ markdown: expect.stringContaining('style-packs：') });

    // 2. 查看资产与配音引擎状态。
    const assetsRes = (await videoTool(
      editor,
      queue,
      unavailableFrames,
      'get_work_outline',
      { includeAssets: true },
      controller.signal,
      services,
    )) as {
      inventory: { assets: unknown[]; speechEngine: { provider: string; configured: boolean } };
    };
    expect(assetsRes.inventory.assets).toEqual([]);
    expect(assetsRes.inventory.speechEngine).toMatchObject({
      provider: 'mcp_speech',
      configured: true,
    });

    // 3. 在提案修改卡中新增人声轨 + 旁白片段（未接受前不改正式作品）。
    const trackCardRes = (await videoTool(
      editor,
      queue,
      unavailableFrames,
      'propose_timeline_edit',
      {
        summary: '新增人声轨并添加开场旁白',
        commands: [
          {
            type: 'add_track',
            track: { id: 'voice-1', kind: 'voice', title: '旁白' },
          },
          {
            type: 'add_clip',
            trackId: 'voice-1',
            clip: {
              id: 'nar-1',
              title: '开场旁白',
              range: { startTick: 0, endTick: 180_000 },
              takes: [
                {
                  id: 'nar-take-1',
                  label: '初稿',
                  payload: { kind: 'narration', text: '欢迎来到全流程自动化演示。', words: [] },
                },
              ],
              activeTakeId: 'nar-take-1',
            },
          },
        ],
      },
      controller.signal,
      services,
    )) as { card: { cardId: string; status: string } };
    expect(trackCardRes.card.status).toBe('pending');
    expect(repo.work.tracks.some((t) => t.id === 'voice-1')).toBe(false);
    editor.review(trackCardRes.card.cardId, 'accept');
    expect(repo.work.tracks.some((t) => t.id === 'voice-1')).toBe(true);

    // 4. propose_custom_scene 拒绝非法非确定性代码且不落盘垃圾文件。
    await expect(
      videoTool(
        editor,
        queue,
        unavailableFrames,
        'propose_custom_scene',
        {
          summary: '非法随机画面',
          takeId: 'bad-take',
          label: '非法',
          fileName: 'bad-scene.ts',
          code: 'export function evalFrame() { return `<rect width="${Math.random()}" />`; }',
          props: {},
        },
        controller.signal,
        services,
      ),
    ).rejects.toThrow(/Math\.random/);
    expect(existsSync(join(dir, 'scenes/.staging/bad-scene.ts'))).toBe(false);

    // 5. propose_custom_scene 编译校验确定性代码，生成待审卡并在接受后转正到 scenes/。
    const customRes = (await videoTool(
      editor,
      queue,
      unavailableFrames,
      'propose_custom_scene',
      {
        summary: '添加片头动态流程画面',
        clipTitle: '片头动画',
        durationTicks: 180_000,
        takeId: 'hero-take',
        label: '片头 v1',
        fileName: 'hero-intro.ts',
        code: `
          export function evalFrame(ctx: { width: number; height: number; progress: number }) {
            const w = Math.round(ctx.width * 0.5 * ctx.progress);
            return \`<rect x="0" y="0" width="\${w}" height="80" fill="#38bdf8" />\`;
          }
        `,
        props: { title: 'Hello' },
      },
      controller.signal,
      services,
    )) as unknown as { stagingPath: string; card: { cardId: string; status: string } };
    expect(customRes.stagingPath).toBe('scenes/.staging/hero-intro.ts');
    expect(customRes.card.status).toBe('pending');
    expect(existsSync(join(dir, customRes.stagingPath))).toBe(true);
    editor.review(customRes.card.cardId, 'accept');

    // 6. propose_narration(synthesize) 合成真实 WAV 并产出可试听修改卡，接受后更新旁白与时长。
    const ttsRes = (await videoTool(
      editor,
      queue,
      unavailableFrames,
      'propose_narration',
      { mode: 'synthesize', clipIds: ['nar-1'], summary: '为开场旁白合成克隆音色' },
      controller.signal,
      services,
    )) as unknown as {
      card: { cardId: string; status: string };
      durationTicks: number;
      wordCount: number;
      audioAssetId?: string;
    };
    expect(ttsRes.card.status).toBe('pending');
    expect(ttsRes.durationTicks).toBe(120_000);
    expect(ttsRes.wordCount).toBeGreaterThan(0);
    expect(ttsRes.audioAssetId).toBeTruthy();
    expect(synthCalls).toHaveLength(1);
    // 未接受修改卡前，旁白仍保持原初稿候选；试看投影可正常计算。
    editor.review(ttsRes.card.cardId, 'preview');
    expect(editor.view().status).toBe('preview');
    editor.review(ttsRes.card.cardId, 'accept');
    const updatedNar = repo.work.tracks.flatMap((t) => t.clips).find((c) => c.id === 'nar-1');
    expect(updatedNar?.range.endTick).toBe(120_000);

    // 7. 锁定旁白片段后，propose_narration(synthesize) 不触发 TTS 并返回 blocked_by_lock 修改卡。
    editor.command({ type: 'lock_clip', clipId: 'nar-1' });
    const blockedTts = (await videoTool(
      editor,
      queue,
      unavailableFrames,
      'propose_narration',
      { mode: 'synthesize', clipIds: ['nar-1'], text: '尝试改写已锁旁白' },
      controller.signal,
      services,
    )) as { card: { status: string } };
    expect(blockedTts.card.status).toBe('blocked_by_lock');
    expect(synthCalls).toHaveLength(1);

    // 8. 导出预检 + 字幕导出（路径严格限定在 exports/，忽略穿越前缀）+ 视频导出。
    const preflight = (await videoTool(
      editor,
      queue,
      unavailableFrames,
      'export',
      { kind: 'preflight' },
      controller.signal,
      services,
    )) as { ok: boolean };
    expect(preflight.ok).toBe(true);

    const srtRes = (await videoTool(
      editor,
      queue,
      unavailableFrames,
      'export',
      { kind: 'subtitles', format: 'srt', outputPath: '../../escape.srt' },
      controller.signal,
      services,
    )) as { outputPath: string; format: string; cueCount: number };
    expect(srtRes.outputPath).toBe('exports/escape.srt');
    expect(srtRes.cueCount).toBe(1);
    expect(readFileSync(join(dir, srtRes.outputPath), 'utf8')).toContain(
      '欢迎来到全流程自动化演示。',
    );

    const videoRes = (await videoTool(
      editor,
      queue,
      unavailableFrames,
      'export',
      { kind: 'video', outputPath: '../demo-final.mp4' },
      controller.signal,
      services,
    )) as { outputPath: string; preflight: { ok: boolean } };
    expect(videoRes.preflight.ok).toBe(true);
    expect(videoRes.outputPath).toBe('exports/demo-final.mp4');
    expect(existsSync(join(dir, videoRes.outputPath))).toBe(true);
    expect(exportedPaths).toEqual([join(dir, videoRes.outputPath)]);
  } finally {
    queue.close();
    repo.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('ACP 新会话首轮附带精简导演引导且次轮不重复注入；Pi 放行全部视频与插件工具', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-guide-')));
  const directory = join(root, 'work');
  const script = join(root, 'guide-agent.mjs');
  const receivedPromptsPath = join(root, 'prompts.json');
  writeFileSync(
    script,
    `import { writeFileSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';
import { agent, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(import.meta.resolve('@agentclientprotocol/sdk'))};
const seen = [];
const h = agent()
  .onRequest('initialize', () => ({ protocolVersion: PROTOCOL_VERSION }))
  .onRequest('session/new', () => ({ sessionId: 's-guide', configOptions: [] }))
  .onRequest('session/prompt', async ({ params }) => {
    seen.push(params.prompt);
    writeFileSync(${JSON.stringify(receivedPromptsPath)}, JSON.stringify(seen));
    await conn.client.notify('session/update', {
      sessionId: params.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '收到' } },
    });
    return { stopReason: 'end_turn' };
  });
const conn = h.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
await conn.closed;
`,
  );
  const config = new AppConfigStore(join(root, 'cfg'));
  config.write({
    ...config.read(),
    preferredAgent: { id: 'synthetic', command: process.execPath, args: [script] },
  });
  const host = new WorkbenchHostController({ config, autoConnectAgent: true });
  try {
    await host.dispatch({ type: 'create_work', directory, title: '引导测试' });
    await vi.waitFor(() => expect(host.getSnapshot().session.connection.status).toBe('ready'), {
      timeout: 15000,
    });
    await host.dispatch({ type: 'send_prompt', text: '第一句任务' });
    await host.dispatch({ type: 'send_prompt', text: '第二句追问' });
    await host.dispatch({ type: 'set_agent_permission_mode', mode: 'full_access' });
    await host.dispatch({ type: 'send_prompt', text: '切换权限' });

    const readPrompt = (name: string) =>
      readFileSync(
        new URL('../../../../../skills/linetest-director/prompts/' + name + '.md', import.meta.url),
        'utf8',
      ).trim();
    const seen = JSON.parse(readFileSync(receivedPromptsPath, 'utf8')) as { text?: string }[][];
    expect(seen).toHaveLength(3);
    expect(seen[2]?.map((block) => block.text)).toEqual([
      '切换权限',
      readPrompt('permission-auto'),
    ]);
    // 首轮 prompt[0] 仍为用户原文，prompt[1] 附带 Linetest 导演上下文，prompt[2] 附带权限档位说明；次轮不再重复注入。
    expect(seen[0]?.[0]?.text).toBe('第一句任务');
    expect(seen[0]?.[1]?.text).toBe(readPrompt('first-turn'));
    expect(seen[0]).toHaveLength(3);
    expect(seen[0]?.[2]?.text).toBe(readPrompt('permission-approval'));
    expect(seen[1]).toHaveLength(1);
    expect(seen[1]?.[0]?.text).toBe('第二句追问');
    // 聊天记录中不污染用户气泡。
    expect(JSON.stringify(host.getSnapshot().session.messages)).not.toContain(
      readPrompt('first-turn'),
    );

    // 验证 preparePiSession 将所有内置视频工具与插件工具写入 Pi 启动脚本。
    const piDir = join(root, 'pi-dir');
    const fakeBin = join(root, 'bin');
    const fakePi = join(fakeBin, 'pi');
    writeFileSync(join(root, 'placeholder'), '');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(piDir, { recursive: true });
    mkdirSync(fakeBin, { recursive: true });
    writeFileSync(fakePi, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const piEnv = preparePiSession(
      piDir,
      [fakeBin],
      { name: 'linetest', command: process.execPath, args: ['bridge.js'], env: [] },
      ['search_media_library'],
    );
    const wrapperContent = readFileSync(piEnv.PI_ACP_PI_COMMAND, 'utf8');
    for (const toolName of Object.keys(VideoToolSchemas)) {
      expect(wrapperContent).toContain('mcp__linetest__' + toolName);
    }
    expect(wrapperContent).toContain('mcp__linetest__search_media_library');
  } finally {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

it('权限档位：完全访问下未锁定修改卡自动接受且可撤销、常规权限自动放行，但定稿锁与清单路径仍硬阻断', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-perm-mode-')));
  const directory = join(root, 'work');
  const script = join(root, 'perm-agent.mjs');
  const resultPath = join(root, 'perm-result.json');
  writeFileSync(
    script,
    `import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { agent, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(import.meta.resolve('@agentclientprotocol/sdk'))};
let workCwd = '';
const h = agent()
  .onRequest('initialize', () => ({ protocolVersion: PROTOCOL_VERSION }))
  .onRequest('session/new', ({ params }) => {
    workCwd = params.cwd;
    return { sessionId: 's-perm', configOptions: [] };
  })
  .onRequest('session/prompt', async ({ params }) => {
    const execRes = await conn.client.request('session/request_permission', {
      sessionId: params.sessionId,
      toolCall: { toolCallId: 'exec-1', kind: 'execute', title: '常规命令' },
      options: [
        { kind: 'allow_once', name: '允许', optionId: 'allow' },
        { kind: 'reject_once', name: '拒绝', optionId: 'deny' },
      ],
    });
    const manifestRes = await conn.client.request('session/request_permission', {
      sessionId: params.sessionId,
      toolCall: {
        toolCallId: 'manifest-1',
        kind: 'edit',
        locations: [{ path: join(workCwd, 'linetest.json') }],
      },
      options: [
        { kind: 'allow_once', name: '允许', optionId: 'allow' },
        { kind: 'reject_once', name: '拒绝', optionId: 'deny' },
      ],
    });
    writeFileSync(
      ${JSON.stringify(resultPath)},
      JSON.stringify({ exec: execRes.outcome, manifest: manifestRes.outcome }),
    );
    return { stopReason: 'end_turn' };
  });
const conn = h.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
await conn.closed;
`,
  );
  const config = new AppConfigStore(join(root, 'cfg'));
  config.write({
    ...config.read(),
    preferredAgent: { id: 'synthetic', command: process.execPath, args: [script] },
  });
  const host = new WorkbenchHostController({ config, autoConnectAgent: true });
  try {
    await host.dispatch({ type: 'create_work', directory, title: '权限档位测试' });
    expect(host.getSnapshot().agentPermissionMode).toBe('approval_required');

    // 切换为完全访问并验证持久化与快照同步。
    await host.dispatch({ type: 'set_agent_permission_mode', mode: 'full_access' });
    expect(host.getSnapshot().agentPermissionMode).toBe('full_access');
    expect(config.read().agentPermissionMode).toBe('full_access');

    await vi.waitFor(() => expect(host.getSnapshot().session.connection.status).toBe('ready'), {
      timeout: 15000,
    });
    // 常规命令自动放行，但直接改写 linetest.json 仍被硬拒绝。
    await host.dispatch({ type: 'send_prompt', text: '测试权限边界' });
    const permRes = JSON.parse(readFileSync(resultPath, 'utf8')) as {
      exec: { optionId?: string };
      manifest: { optionId?: string };
    };
    expect(permRes.exec.optionId).toBe('allow');
    expect(permRes.manifest.optionId).toBe('deny');

    // 直接验证 WorkEditor 在自动接受开启时：未锁定卡自动 accepted 且可撤销，定稿锁卡仍保持 blocked_by_lock。
    const repo = WorkRepository.create(
      join(root, 'work-ed'),
      coreDomain.create('自动接受', '16:9'),
    );
    try {
      let auto = true;
      const ed = new WorkEditor(
        repo,
        new SessionLog(repo.index, () => {}),
        coreDomain,
        () => {},
        () => auto,
      );
      const card = ed.propose({
        summary: '切竖屏',
        commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
        tunableParams: [],
        stagingScenePaths: [],
      });
      expect(card.status).toBe('accepted');
      expect(repo.work.aspectRatio).toBe('9:16');
      expect(ed.undoCount).toBe(1);
      ed.history('undo');
      expect(repo.work.aspectRatio).toBe('16:9');

      // 锁定片段后，即使处于自动接受模式也绝不自动应用，返回 blocked_by_lock。
      const mainTrack = repo.work.tracks.find((t) => t.kind === 'main');
      expect(mainTrack).toBeDefined();
      if (!mainTrack) throw new Error('缺少主画面轨');
      ed.command([
        {
          type: 'add_clip',
          trackId: mainTrack.id,
          clip: {
            id: 'locked-clip',
            title: '已定稿镜头',
            range: { startTick: 0, endTick: 60_000 },
            takes: [
              {
                id: 't1',
                label: 'v1',
                payload: { kind: 'primitive_scene', objects: [], actions: [] },
              },
            ],
            activeTakeId: 't1',
            cues: [],
            effects: [],
            locks: { locked: false, elementIds: [] },
            provenance: [],
            aspectOverrides: {},
          },
        },
        { type: 'lock_clip', clipId: 'locked-clip' },
      ]);
      const blockedCard = ed.propose({
        summary: '尝试改已锁片段',
        commands: [{ type: 'remove_clip', clipId: 'locked-clip' }],
        tunableParams: [],
        stagingScenePaths: [],
      });
      expect(blockedCard.status).toBe('blocked_by_lock');
      expect(repo.work.tracks.flatMap((t) => t.clips).some((c) => c.id === 'locked-clip')).toBe(
        true,
      );
      auto = false;
    } finally {
      repo.close();
    }
  } finally {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

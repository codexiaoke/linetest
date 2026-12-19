import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { JobRecord } from '@linetest/contracts';
import { AcpInteractions } from '../acp/acp-interactions.js';
import { JobQueue } from '../../infra/job-queue.js';
import { coreDomain, type FrameInspectorPort } from '../../infra/ports.js';
import { SessionLog } from '../../domains/work/storage/session-log.js';
import { ToolBridgeServer } from '../acp/tool-bridge-server.js';
import { videoTool } from '../video-tools/video-tools.js';
import { WorkEditor } from '../../domains/work/editor/work-editor.js';
import { WorkRepository } from '../../domains/work/storage/work-repository.js';

let root: string;
let repo: WorkRepository;
let log: SessionLog;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lt-cancel-'));
  repo = WorkRepository.create(root, coreDomain.create('取消合成任务', '16:9'));
  log = new SessionLog(repo.index, () => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  repo.close();
  rmSync(root, { recursive: true, force: true });
});

it('取消卡片的落盘失败时，信号取消与关闭仍结算所有权限和澄清请求', async () => {
  const interactions = new AcpInteractions(log);
  const requester = new AbortController();
  const request = {
    sessionId: 'session',
    toolCall: { toolCallId: 'tool', title: '合成请求' },
    options: [{ kind: 'allow_once' as const, optionId: 'yes', name: '允许' }],
  };
  const first = interactions.permission(request, requester.signal);
  const second = interactions.permission(request, new AbortController().signal);
  const form = interactions.clarify(
    {
      sessionId: 'session',
      mode: 'form',
      message: '合成澄清',
      requestedSchema: { type: 'object', properties: { reply: { type: 'string' } } },
    },
    new AbortController().signal,
  );
  const stored = vi.spyOn(repo.index, 'saveMessage').mockImplementation(() => {
    throw new Error('磁盘已满');
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  requester.abort();
  interactions.close();
  expect(await Promise.all([first, second, form])).toEqual([
    { outcome: { outcome: 'cancelled' } },
    { outcome: { outcome: 'cancelled' } },
    { action: 'cancel' },
  ]);
  interactions.close();
  expect(stored).toHaveBeenCalledTimes(3);
});

it('断开工具桥同时取消运行中及排队的抽帧请求，原会话凭密钥重连后仍可调用', async () => {
  const queue = new JobQueue(1);
  const editor = new WorkEditor(repo, log, coreDomain, () => {});
  const jobs = new Map<string, JobRecord['state']['status']>();
  queue.subscribe((job) => jobs.set(job.id, job.state.status));
  const running: AbortSignal[] = [];
  const inspector: FrameInspectorPort = {
    inspect(_work, _input, signal) {
      running.push(signal);
      return new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      );
    },
  };
  const requests: AbortSignal[] = [];
  const bridge = new ToolBridgeServer((name, input, signal) => {
    requests.push(signal);
    return videoTool({ editor, queue, frames: inspector, name, input, request: signal });
  });
  const sockets: Socket[] = [];
  async function connect(token: string) {
    const socket = createConnection(bridge.address);
    sockets.push(socket);
    await once(socket, 'connect');
    socket.write(JSON.stringify({ token }) + '\n');
    return socket;
  }
  try {
    await bridge.listen();
    const active = await connect(bridge.token);
    const [ready] = await once(active, 'data');
    expect(JSON.parse(String(ready))).toEqual({ ready: true });
    for (const id of ['running', 'queued']) {
      active.write(
        JSON.stringify({
          id,
          name: 'preview_canvas',
          input: { atSec: [0 / 30], aspectRatio: '16:9' },
        }) + '\n',
      );
    }
    await vi.waitFor(() => expect([...jobs.values()]).toEqual(['running', 'queued']));
    active.destroy();
    await vi.waitFor(() => expect([...jobs.values()]).toEqual(['cancelled', 'cancelled']));
    expect(new Set(requests).size).toBe(2);
    expect(requests.every((signal) => signal.aborted)).toBe(true);
    expect(running).toHaveLength(1);
    expect(running[0]?.aborted).toBe(true);
    const denied = await connect('错误密钥');
    await once(denied, 'close');
    const next = await connect(bridge.token);
    await once(next, 'data');
    next.write(JSON.stringify({ id: 'retry', name: 'inspect_work', input: {} }) + '\n');
    const [response] = await once(next, 'data');
    expect(JSON.parse(String(response))).toMatchObject({
      id: 'retry',
      output: { outline: expect.any(Object) },
    });
  } finally {
    for (const socket of sockets) socket.destroy();
    await bridge.close();
    queue.close();
    expect(existsSync(bridge.directory)).toBe(false);
  }
});

it('长连接忽略已回执的提交取消，停止回合取消后台导出和抽帧', async () => {
  const queue = new JobQueue(2);
  const editor = new WorkEditor(repo, log, coreDomain, () => {});
  const turn = new AbortController();
  const running = new Map<string, AbortSignal>();
  const wait = (kind: string, signal: AbortSignal) => {
    running.set(kind, signal);
    return new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
    );
  };
  const inspector: FrameInspectorPort = {
    inspect: (_work, _input, signal) => wait('frames', signal),
  };
  const bridge = new ToolBridgeServer(
    (name, input, signal) =>
      videoTool({
        editor,
        queue,
        frames: inspector,
        name,
        input,
        request: signal,
        services: {
          exportWork: (_work, _dir, _preset, options) => wait('export', options.signal),
        },
      }),
    [],
    () => turn.signal,
  );
  await bridge.listen();
  const socket = createConnection(bridge.address);
  const send = (message: unknown) => socket.write(JSON.stringify(message) + '\n');
  try {
    await once(socket, 'connect');
    send({ token: bridge.token });
    await once(socket, 'data');
    send({ id: 'a', name: 'export_work', input: { kind: 'video' } });
    await once(socket, 'data');
    send({
      id: 'b',
      name: 'preview_canvas',
      input: { atSec: [0 / 30], aspectRatio: '16:9' },
    });
    await vi.waitFor(() => expect(running.size).toBe(2));
    send({ cancel: 'a' });
    send({ cancel: 'a' });
    expect(running.get('export')?.aborted).toBe(false);
    expect(running.get('frames')?.aborted).toBe(false);
    turn.abort();
    await vi.waitFor(() => expect(running.get('export')?.aborted).toBe(true));
    await vi.waitFor(() => expect(running.get('frames')?.aborted).toBe(true));
  } finally {
    socket.destroy();
    await bridge.close();
    queue.close();
    expect(existsSync(bridge.directory)).toBe(false);
  }
});

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect } from 'vitest';
import {
  detectInstalledAgents,
  electronNodeExecutable,
  inspectAgentAvailability,
  resolveAgent,
  resolveCliExecutable,
  resolveExecutable,
} from '../acp/agent-process.js';
import { prepareManagedAgentAdapter } from '../acp/agent-adapters.js';

function makeExe(dir: string, name: string, content = '') {
  const file = join(dir, name + (process.platform === 'win32' ? '.exe' : ''));
  writeFileSync(file, content, { mode: 0o700 });
  return file;
}

it('自动探测按预设顺序选取已安装通道，显式指定的命令缺失时报告失败', () => {
  const bin = mkdtempSync(join(tmpdir(), 'lt-probe-'));
  const install = (name: string) => makeExe(bin, name);
  try {
    expect(detectInstalledAgents([bin])).toEqual([]);
    install('agy');
    expect(detectInstalledAgents([bin]).map((a) => a.id)).toEqual(['antigravity']);
    expect(resolveAgent(null, [bin])).toMatchObject({
      id: 'antigravity',
      args: ['acp'],
      adapterSource: 'native',
    });
    install('gemini');
    expect(detectInstalledAgents([bin]).map((a) => a.id)).toEqual(['gemini', 'antigravity']);
    expect(resolveAgent(null, [bin])).toMatchObject({ id: 'gemini', args: ['--acp'] });
    install('opencode');
    expect(detectInstalledAgents([bin]).map((a) => a.id)).toEqual([
      'opencode',
      'gemini',
      'antigravity',
    ]);
    expect(resolveAgent(null, [bin])).toMatchObject({ id: 'opencode', args: ['acp'] });
    install('claude-agent-acp');
    expect(resolveAgent(null, [bin]).id).toBe('claude');
    install('pi-acp');
    expect(resolveAgent(null, [bin]).id).toBe('pi');
    const codex = { id: 'codex', command: 'codex-acp', args: [] };
    expect(() => resolveAgent(codex, [bin])).toThrow('codex-acp');
    install('codex-acp');
    expect(resolveAgent(null, [bin]).id).toBe('codex');
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

it('仅有本机 codex/pi CLI 时自动命中内置适配器；未装 CLI 时不误报可用', () => {
  const root = mkdtempSync(join(tmpdir(), 'lt-bundled-'));
  const bin = join(root, 'bin');
  const bundled = join(root, 'bundled');
  const managed = join(root, 'managed');
  mkdirSync(bin);
  mkdirSync(bundled);
  mkdirSync(managed);
  writeFileSync(join(bundled, 'codex-acp.mjs'), 'export {};\n');
  writeFileSync(join(bundled, 'pi-acp.mjs'), 'export {};\n');
  const options = { bundledAdaptersDir: bundled, managedAdaptersDir: managed };
  try {
    // 只有内置适配器但本机没有任何 CLI，不得误判就绪。
    expect(detectInstalledAgents([bin], options)).toEqual([]);
    expect(() =>
      resolveAgent({ id: 'codex', command: 'codex-acp', args: [] }, [bin], options),
    ).toThrow(/codex-acp.*codex CLI/);

    // 安装本机 pi CLI 后自动启用内置 pi-acp.mjs。
    makeExe(bin, 'pi');
    const piResolved = resolveAgent(null, [bin], options);
    expect(piResolved.id).toBe('pi');
    expect(piResolved.adapterSource).toBe('bundled');
    expect(piResolved.command).toBe(process.execPath);
    expect(piResolved.prefix).toEqual([realpathSync(join(bundled, 'pi-acp.mjs'))]);

    // 安装本机 codex CLI 后自动按优先级命中内置 codex-acp.mjs。
    makeExe(bin, 'codex');
    const avail = inspectAgentAvailability([bin], options);
    expect(avail.find((a) => a.id === 'codex')).toMatchObject({
      status: 'ready',
      cliInstalled: true,
      adapterSource: 'bundled',
    });
    expect(resolveAgent(null, [bin], options)).toMatchObject({
      id: 'codex',
      adapterSource: 'bundled',
      prefix: [realpathSync(join(bundled, 'codex-acp.mjs'))],
    });

    // 若系统 PATH 也装了全局 codex-acp，优先使用系统版本。
    makeExe(bin, 'codex-acp');
    expect(resolveAgent(null, [bin], options)).toMatchObject({
      id: 'codex',
      adapterSource: 'system',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('仅有本机 claude CLI 时诊断为待准备适配器，私有目录原子安装后即刻就绪并在失败时保留旧版', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lt-managed-'));
  const bin = join(root, 'bin');
  const managed = join(root, 'managed');
  mkdirSync(bin);
  mkdirSync(managed);
  const options = { bundledAdaptersDir: null, managedAdaptersDir: managed };
  try {
    // 未安装 claude CLI 时拒绝准备适配器。
    await expect(
      prepareManagedAgentAdapter('claude', {
        managedDir: managed,
        dirs: [bin],
        resolveExecutable,
      }),
    ).rejects.toThrow(/claude CLI/);

    makeExe(bin, 'claude');
    const before = inspectAgentAvailability([bin], options);
    expect(before.find((a) => a.id === 'claude')).toMatchObject({
      status: 'needs_adapter',
      cliInstalled: true,
      canPrepareAdapter: true,
    });
    expect(() =>
      resolveAgent({ id: 'claude', command: 'claude-agent-acp', args: [] }, [bin], options),
    ).toThrow(/准备适配器/);

    // 模拟在私有目录成功安装 v1。
    const prepared = await prepareManagedAgentAdapter('claude', {
      managedDir: managed,
      dirs: [bin],
      resolveExecutable,
      installer: async ({ stageDir }) => {
        const stagedBin = join(stageDir, 'node_modules', '.bin');
        mkdirSync(stagedBin, { recursive: true });
        writeFileSync(join(stagedBin, 'claude-agent-acp.mjs'), '// v1\n');
        makeExe(stagedBin, 'claude-agent-acp', '#!/usr/bin/env node\n// v1\n');
      },
    });
    expect(existsSync(prepared.binPath)).toBe(true);

    const after = inspectAgentAvailability([bin], options);
    expect(after.find((a) => a.id === 'claude')).toMatchObject({
      status: 'ready',
      cliInstalled: true,
      adapterSource: 'managed',
    });
    expect(resolveAgent(null, [bin], options)).toMatchObject({
      id: 'claude',
      adapterSource: 'managed',
    });

    // 模拟二次升级失败时自动回滚保留 v1，且清理暂存目录。
    await expect(
      prepareManagedAgentAdapter('claude', {
        managedDir: managed,
        dirs: [bin],
        resolveExecutable,
        installer: async () => {
          throw new Error('模拟网络中断');
        },
      }),
    ).rejects.toThrow('模拟网络中断');
    expect(readFileSync(prepared.binPath, 'utf8')).toContain('v1');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('macOS 后台 Node 兼容子进程优先选用同包 LSUIElement Helper，避免弹出多余 Dock 图标', () => {
  const root = mkdtempSync(join(tmpdir(), 'linetest-helper-'));
  try {
    const appMain = join(root, 'Linetest.app', 'Contents', 'MacOS', 'Linetest');
    const appHelper = join(
      root,
      'Linetest.app',
      'Contents',
      'Frameworks',
      'Linetest Helper.app',
      'Contents',
      'MacOS',
      'Linetest Helper',
    );
    mkdirSync(join(root, 'Linetest.app', 'Contents', 'MacOS'), { recursive: true });
    writeFileSync(appMain, '');
    // Helper 尚未存在时安全回退到主可执行文件。
    expect(electronNodeExecutable(appMain, 'darwin')).toBe(appMain);

    mkdirSync(
      join(
        root,
        'Linetest.app',
        'Contents',
        'Frameworks',
        'Linetest Helper.app',
        'Contents',
        'MacOS',
      ),
      {
        recursive: true,
      },
    );
    writeFileSync(appHelper, '');
    expect(electronNodeExecutable(appMain, 'darwin')).toBe(appHelper);
    // 非 macOS 或普通 node 二进制保持原样返回。
    expect(electronNodeExecutable(appMain, 'win32')).toBe(appMain);
    expect(electronNodeExecutable('/usr/local/bin/node', 'darwin')).toBe('/usr/local/bin/node');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('codex 与 codex-acp 同在 npm 全局 bin 时，跑得通的同目录 CLI 仍被选用；其他目录优先，残缺垫片不选', () => {
  const global = mkdtempSync(join(tmpdir(), 'lt-global-bin-'));
  const other = mkdtempSync(join(tmpdir(), 'lt-other-bin-'));
  const sibling = makeExe(global, 'codex');
  // 只有适配器同目录有 codex：试跑通过就用它，不让适配器退回自带的旧版。
  expect(resolveCliExecutable('codex', [global], global, () => true)).toBe(sibling);
  // 同目录是残缺垫片：试跑失败时不选。
  expect(resolveCliExecutable('codex', [global], global, () => false)).toBeUndefined();
  // 其他目录也有：优先其他目录，不需要试跑同目录候选。
  const elsewhere = makeExe(other, 'codex');
  let probed = false;
  const pick = resolveCliExecutable('codex', [global, other], global, () => (probed = true));
  expect(pick).toBe(elsewhere);
  expect(probed).toBe(false);
  // 适配器目录不在搜索路径里时，不回退到它。
  expect(resolveCliExecutable('codex', [], global, () => true)).toBeUndefined();
  rmSync(global, { recursive: true, force: true });
  rmSync(other, { recursive: true, force: true });
});

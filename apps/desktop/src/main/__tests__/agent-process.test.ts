import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect } from 'vitest';
import { detectInstalledAgents, resolveAgent } from '../agent-process.js';

it('自动探测按预设顺序选取已安装通道，显式指定的命令缺失时报告失败', () => {
  const bin = mkdtempSync(join(tmpdir(), 'lt-probe-'));
  const install = (name: string) =>
    writeFileSync(join(bin, name + (process.platform === 'win32' ? '.exe' : '')), '', {
      mode: 0o700,
    });
  try {
    expect(detectInstalledAgents([bin])).toEqual([]);
    install('gemini');
    expect(detectInstalledAgents([bin]).map((a) => a.id)).toEqual(['gemini']);
    expect(resolveAgent(null, [bin])).toMatchObject({ id: 'gemini', args: ['--acp'] });
    install('opencode');
    expect(detectInstalledAgents([bin]).map((a) => a.id)).toEqual(['opencode', 'gemini']);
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

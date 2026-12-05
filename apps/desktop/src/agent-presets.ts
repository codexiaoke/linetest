import type { PreferredAgent } from '@linetest/contracts';

/** 主进程按此顺序自动探测；工作台选择同一预设后持久化完全相同的命令与参数。 */
export const AGENT_PRESETS = [
  { id: 'codex', command: 'codex-acp', args: [] },
  { id: 'pi', command: 'pi-acp', args: [] },
  { id: 'claude', command: 'claude-agent-acp', args: [] },
  { id: 'opencode', command: 'opencode', args: ['acp'] },
  { id: 'gemini', command: 'gemini', args: ['--acp'] },
] satisfies PreferredAgent[];

import type { McpServerStdio } from '@agentclientprotocol/sdk';
import { mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { VideoToolSchemas } from '@linetest/contracts';
import { resolveExecutable } from '../acp/agent-process.js';
import { writeFileAtomic } from '../../infra/atomic-fs.js';
import type { BuiltinCatalog } from './builtin-provider-catalog.js';
import { prepareBuiltinProfile } from './builtin-director.js';
import type { BuiltinDirectorConfig } from '@linetest/contracts';

function disabledGlobalServers() {
  // Pi 会在启动时连接全局 MCP。仅取名称生成本次禁用项，不复制用户的命令、环境或凭据。
  const dir = process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent');
  try {
    const raw = readFileSync(join(dir, 'mcp.json'), 'utf8').replace(/^\uFEFF/, '');
    const { mcpServers } = z
      .object({ mcpServers: z.record(z.string(), z.unknown()).optional() })
      .parse(JSON.parse(raw));
    return Object.fromEntries(
      Object.keys(mcpServers ?? {}).map((name) => [name, { enabled: false }]),
    );
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return {};
    throw new Error('无法读取 Pi 的全局 MCP 配置', { cause: error });
  }
}

export interface PiBuiltinRuntime {
  cli: string;
  redaction: string;
  systemPrompt: string;
  directory: string;
  config: BuiltinDirectorConfig;
  catalog: BuiltinCatalog;
}

export interface PreparePiSessionOptions {
  extraToolNames?: readonly string[] | undefined;
  builtin?: PiBuiltinRuntime | undefined;
}

/** Pi 忽略 session/new 的 MCP 清单。只信任宿主创建的空目录，与用户作品和其中的扩展彻底隔离。 */
export function preparePiSession(
  directory: string,
  dirs: string[],
  bridge: McpServerStdio,
  options: PreparePiSessionOptions = {},
) {
  const { extraToolNames = [], builtin } = options;
  const pi = resolveExecutable(builtin?.cli ?? 'pi', builtin ? [] : dirs);
  if (!pi) throw new Error('未找到 Pi 可执行文件');
  mkdirSync(join(directory, '.pi'), { mode: 0o700 });
  writeFileAtomic(
    join(directory, '.pi', 'mcp.json'),
    JSON.stringify({
      autoEnableCodemode: false,
      mcpServers: {
        ...(builtin ? {} : disabledGlobalServers()),
        linetest: {
          command: bridge.command,
          args: bridge.args,
          exposure: 'direct',
          env: Object.fromEntries(bridge.env.map(({ name, value }) => [name, value])),
        },
      },
    }),
  );
  // --no-extensions 也会关闭内置 MCP。只重新加载 builtin:mcp，并限定模型的完整工具清单（含启用的插件工具）。
  const tools = [...new Set([...Object.keys(VideoToolSchemas), ...extraToolNames])]
    .map((name) => 'mcp__linetest__' + name)
    .join(',');
  const argv = [
    pi.command,
    ...pi.prefix,
    ...(builtin
      ? ['--no-session', '--no-skills', '--no-context-files', '--no-prompt-templates']
      : []),
    '--approve',
    '--no-builtin-tools',
    '--no-extensions',
    '-e',
    'builtin:mcp',
    ...(builtin ? ['-e', builtin.redaction] : []),
    '--tools',
    tools,
  ];
  const windows = process.platform === 'win32';
  const name = builtin ? 'linetest-pi' : 'pi';
  const wrapper = join(directory, windows ? name + '.cmd' : name);
  const quote = (arg: string) =>
    windows ? '"' + arg.replaceAll('%', '%%') + '"' : "'" + arg.replaceAll("'", "'\\''") + "'";
  const command = argv.map(quote).join(' ');
  writeFileAtomic(
    wrapper,
    windows
      ? '@echo off\r\nsetlocal DisableDelayedExpansion\r\n' + command + ' %*\r\n'
      : '#!/bin/sh\nexec ' + command + ' "$@"\n',
    { mode: 0o700 },
  );
  return {
    ...(builtin
      ? prepareBuiltinProfile(
          builtin.directory,
          builtin.config,
          builtin.catalog,
          builtin.systemPrompt,
        )
      : {}),
    PI_ACP_PI_COMMAND: wrapper,
    ...(pi.prefix.length ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
  };
}

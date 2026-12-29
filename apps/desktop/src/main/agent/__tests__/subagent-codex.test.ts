import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  extractCodexMcpServerNames,
  prepareCodexSubagentConfig,
} from '../orchestration/subagent-codex.js';

let root = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lt-codex-subagent-test-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

it('仅提取全局 config.toml 中的 MCP 表名，忽略注释、linetest 与任何凭据值', () => {
  const toml = [
    '# [mcp_servers.commented]',
    '[mcp_servers.dbx]',
    'command = "dbx-mcp"',
    'bearer_token = "synthetic-secret-token"',
    '[mcp_servers.dbx.env]',
    'API_KEY = "synthetic-secret-key"',
    '[mcp_servers."galley-studio"]',
    'url = "https://example.invalid/mcp"',
    "[mcp_servers.'custom.srv']",
    'command = "custom"',
    '[mcp_servers.linetest]',
    'command = "should-not-disable"',
    'mcp_servers.inline_srv.command = "inline"',
  ].join('\n');

  expect(extractCodexMcpServerNames(toml)).toEqual([
    'custom.srv',
    'dbx',
    'galley-studio',
    'inline_srv',
  ]);
});

it('隔离 Codex 只读子智能体：写精简基础指令、禁用全局 MCP/技能/无关特性并保留外部路由配置', () => {
  const cwd = join(root, 'child');
  const codexHome = join(root, 'codex-home');
  const homeDir = join(root, 'fake-home');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(join(codexHome, 'skills', '.system', 'sys-skill'), { recursive: true });
  mkdirSync(join(codexHome, 'skills', 'user-dir'), { recursive: true });
  mkdirSync(join(homeDir, '.agents', 'skills', 'agent-skill'), { recursive: true });

  writeFileSync(
    join(codexHome, 'config.toml'),
    [
      '[mcp_servers.galley]',
      'url = "https://example.invalid/mcp"',
      'bearer_token = "synthetic-secret-value"',
      '[mcp_servers.linetest]',
      'command = "ignored"',
    ].join('\n'),
  );
  writeFileSync(
    join(codexHome, 'skills', '.system', 'sys-skill', 'SKILL.md'),
    '---\nname: system-docs\ndescription: sys\n---\nbody',
  );
  writeFileSync(
    join(codexHome, 'skills', 'user-dir', 'SKILL.md'),
    '---\nname: coding-standards\ndescription: user\n---\nbody',
  );
  writeFileSync(
    join(homeDir, '.agents', 'skills', 'agent-skill', 'SKILL.md'),
    '# No frontmatter skill',
  );

  const raw = prepareCodexSubagentConfig(cwd, {
    codexHome,
    homeDir,
    inheritedConfig: JSON.stringify({
      model_provider: 'custom-gw',
      features: { keep_me: true, plugins: true },
      mcp_servers: { existing_ext: { enabled: false } },
      skills: { config: [{ name: 'already-disabled', enabled: false }] },
    }),
  });

  expect(raw).not.toContain('synthetic-secret-value');
  expect(raw).not.toContain('https://example.invalid');

  const parsed = JSON.parse(raw) as {
    model_provider: string;
    model_instructions_file: string;
    features: Record<string, unknown>;
    mcp_servers: Record<string, unknown>;
    skills: { config: Array<{ name: string; enabled: boolean }> };
  };

  expect(parsed.model_provider).toBe('custom-gw');
  expect(parsed.model_instructions_file).toBe(join(cwd, 'codex-subagent-instructions.md'));
  const instructions = readFileSync(parsed.model_instructions_file, 'utf8');
  expect(instructions).toContain('mcp__linetest__preview_canvas');
  expect(instructions).not.toContain('JavaScript');
  expect(instructions.length).toBeLessThan(1_200);

  expect(parsed.features).toMatchObject({
    keep_me: true,
    apps: false,
    plugins: false,
    memories: false,
    hooks: false,
    sleep_tool: false,
    shell_tool: false,
    unified_exec: false,
    deferred_tool_world_state: false,
    mcp_lazy_stdio_startup: false,
    multi_agent: false,
  });
  expect(parsed.mcp_servers).toEqual({
    existing_ext: { enabled: false },
    galley: { enabled: false },
  });
  expect(parsed.skills.config).toEqual([
    { name: 'already-disabled', enabled: false },
    { name: 'agent-skill', enabled: false },
    { name: 'coding-standards', enabled: false },
    { name: 'system-docs', enabled: false },
  ]);
});

it('缺少全局配置或继承 JSON 非法时安全降级，仍生成精简只读配置', () => {
  const cwd = join(root, 'empty-child');
  mkdirSync(cwd, { recursive: true });
  const raw = prepareCodexSubagentConfig(cwd, {
    codexHome: join(root, 'missing-codex'),
    homeDir: join(root, 'missing-home'),
    inheritedConfig: '{invalid-json',
  });
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  expect(parsed.model_instructions_file).toBe(join(cwd, 'codex-subagent-instructions.md'));
  expect(parsed.mcp_servers).toBeUndefined();
  expect(parsed.skills).toBeUndefined();
});

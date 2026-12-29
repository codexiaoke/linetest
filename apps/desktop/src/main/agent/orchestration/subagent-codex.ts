import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { writeFileAtomic } from '../../infra/atomic-fs.js';

const CODEX_SUBAGENT_BASE_INSTRUCTIONS = [
  'You are a read-only subagent inside Linetest.',
  'Only call the connected Linetest read-only MCP tools (`mcp__linetest__preview_canvas`, `mcp__linetest__inspect_work`, `mcp__linetest__inspect_media`). When Codex invokes MCP tools via its built-in `exec` tool wrapper, call `tools.mcp__linetest__preview_canvas(...)` directly and emit every `image` and `text` item from `result.content` (`image(c)` / `text(c.text)`).',
  'For `mcp__linetest__preview_canvas`, prefer `batch` (2–4 groups, ≤16 total frames, each group `{rangeSec:[s,e],sampleCount?,region?:[l,t,w,h]}` or `{atSec:[...],region?}`; keep only `aspectRatio`/`cardId`/`planId` at top level, never `maxEdge`/`fps`/`region` alongside `batch`). Call directly without probing `ALL_TOOLS` first.',
  'Never run OS shell or file commands, never read local files directly, never call other MCP servers, never spawn subagents, and never ask the user questions.',
  'Judge strictly from images and tool outputs received in this session. Follow the delegated task and review guidelines in the user message, and reply concisely in Simplified Chinese.',
].join('\n');

/**
 * 子智能体仅可使用 Linetest 只读 MCP 工具；关闭 Codex 内置插件、应用、全局记忆、
 * 全局钩子、命令执行、休眠与延迟工具发现，避免无关上下文和额外工具检索回合。
 * Codex app-server 会静默忽略未知的 features 键，兼容不同版本的本机 CLI。
 */
const DISABLED_CODEX_SUBAGENT_FEATURES: Readonly<Record<string, false>> = {
  apps: false,
  plugins: false,
  memories: false,
  hooks: false,
  sleep_tool: false,
  shell_tool: false,
  unified_exec: false,
  goals: false,
  image_generation: false,
  browser_use: false,
  computer_use: false,
  view_image: false,
  tool_suggest: false,
  deferred_tool_world_state: false,
  mcp_lazy_stdio_startup: false,
  multi_agent: false,
};

const MCP_SERVER_HEADER_RE =
  /^\s*\[\s*mcp_servers\.(?:"([^"\\]+)"|'([^']+)'|([A-Za-z0-9_-]+))(?:\.|\s*\])/u;
const MCP_SERVER_DOTTED_RE = /^\s*mcp_servers\.(?:"([^"\\]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*\./u;
const FRONTMATTER_BLOCK_RE = /^---\r?\n([\s\S]*?)\r?\n---/u;
const FRONTMATTER_NAME_RE = /^name:\s*['"]?([^\r\n'"]+)['"]?\s*$/mu;
const MAX_DISABLED_SKILLS = 200;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 仅提取全局 Codex 配置中的 `[mcp_servers.<name>]` 表名用于本次会话禁用，
 * 绝不读取、复制或透传任何服务器地址、命令、环境变量或凭据。
 */
export function extractCodexMcpServerNames(tomlText: string): string[] {
  const names = new Set<string>();
  for (const rawLine of tomlText.replace(/^\uFEFF/, '').split(/\r?\n/u)) {
    if (/^\s*#/u.test(rawLine)) continue;
    const match = MCP_SERVER_HEADER_RE.exec(rawLine) ?? MCP_SERVER_DOTTED_RE.exec(rawLine);
    const name = match?.[1] ?? match?.[2] ?? match?.[3];
    if (name && name !== 'linetest') names.add(name);
  }
  return [...names].sort((a, b) => a.localeCompare(b, 'en'));
}

function readGlobalCodexMcpNames(codexHome: string): string[] {
  try {
    return extractCodexMcpServerNames(readFileSync(join(codexHome, 'config.toml'), 'utf8'));
  } catch {
    // 缺失或不可读的用户配置不阻塞只读子智能体启动。
    return [];
  }
}

function readSkillFrontmatterName(skillFile: string, fallback: string): string {
  try {
    const head = readFileSync(skillFile, 'utf8').slice(0, 1024);
    const block = FRONTMATTER_BLOCK_RE.exec(head)?.[1];
    return (block && FRONTMATTER_NAME_RE.exec(block)?.[1]?.trim()) || fallback;
  } catch {
    return fallback;
  }
}

function collectSkillNamesFromDir(dir: string, out: Set<string>, depth = 0): void {
  if (depth > 1 || out.size >= MAX_DISABLED_SKILLS) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (out.size >= MAX_DISABLED_SKILLS) break;
    if (entry.name.startsWith('.') && entry.name !== '.system') continue;
    const child = join(dir, entry.name);
    const skillFile = join(child, 'SKILL.md');
    if (existsSync(skillFile)) {
      out.add(readSkillFrontmatterName(skillFile, entry.name));
      continue;
    }
    if (depth === 0 && entry.isDirectory() && entry.name === '.system') {
      collectSkillNamesFromDir(child, out, depth + 1);
    }
  }
}

function readGlobalCodexSkillNames(codexHome: string, homeDir: string): string[] {
  const names = new Set<string>();
  collectSkillNamesFromDir(join(codexHome, 'skills'), names);
  collectSkillNamesFromDir(join(homeDir, '.agents', 'skills'), names);
  return [...names].sort((a, b) => a.localeCompare(b, 'en'));
}

function parseInheritedCodexConfig(raw: string | undefined): Record<string, unknown> {
  if (!raw?.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export interface PrepareCodexSubagentOptions {
  readonly codexHome?: string | undefined;
  readonly homeDir?: string | undefined;
  readonly inheritedConfig?: string | undefined;
}

/**
 * 为只读 Codex ACP 子智能体生成精简隔离的 `CODEX_CONFIG`：
 * 1. 用极简只读指令替换 Codex 默认软件工程基础提示；
 * 2. 禁用全局插件、Apps、无关内置工具与延迟工具检索；
 * 3. 按名禁用全局 `config.toml` 中除 `linetest` 外的 MCP 服务器与全局编程技能；
 * 4. 保留外部环境可能注入的模型路由等其它配置项。
 */
export function prepareCodexSubagentConfig(
  cwd: string,
  options: PrepareCodexSubagentOptions = {},
): string {
  const homeDir = options.homeDir ?? homedir();
  const codexHome = options.codexHome?.trim() || join(homeDir, '.codex');
  const instructionsPath = join(cwd, 'codex-subagent-instructions.md');
  writeFileAtomic(instructionsPath, CODEX_SUBAGENT_BASE_INSTRUCTIONS, { mode: 0o600 });

  const inherited = parseInheritedCodexConfig(options.inheritedConfig);
  const prevFeatures = isRecord(inherited.features) ? inherited.features : {};
  const prevMcp = isRecord(inherited.mcp_servers) ? inherited.mcp_servers : {};
  const prevSkills = isRecord(inherited.skills) ? inherited.skills : {};
  const prevSkillRules = Array.isArray(prevSkills.config) ? prevSkills.config : [];

  const disabledMcp = Object.fromEntries(
    readGlobalCodexMcpNames(codexHome).map((name) => [name, { enabled: false }]),
  );
  const disabledSkills = readGlobalCodexSkillNames(codexHome, homeDir).map((name) => ({
    name,
    enabled: false,
  }));

  const merged: Record<string, unknown> = {
    ...inherited,
    model_instructions_file: instructionsPath,
    features: { ...prevFeatures, ...DISABLED_CODEX_SUBAGENT_FEATURES },
    ...(Object.keys(prevMcp).length > 0 || Object.keys(disabledMcp).length > 0
      ? { mcp_servers: { ...prevMcp, ...disabledMcp } }
      : {}),
    ...(prevSkillRules.length > 0 || disabledSkills.length > 0
      ? { skills: { ...prevSkills, config: [...prevSkillRules, ...disabledSkills] } }
      : {}),
  };
  return JSON.stringify(merged);
}

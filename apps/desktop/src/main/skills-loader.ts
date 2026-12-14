import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import {
  DIRECTOR_PACK_CATALOG,
  DirectorSkillsStateSchema,
  type DirectorSkillSummary,
  type DirectorSkillsState,
} from '@linetest/contracts';

const BUILTIN_SKILL_META: Record<string, { label: string; category: 'genre' | 'capability' }> = {
  explainer: { label: '科普解说', category: 'genre' },
  'talking-head': { label: '口播精剪', category: 'genre' },
  vlog: { label: '旅行 Vlog', category: 'genre' },
  product: { label: '产品介绍', category: 'genre' },
  news: { label: '新闻快讯', category: 'genre' },
  course: { label: '课程录屏', category: 'genre' },
  portrait: { label: '9:16 竖屏重排', category: 'capability' },
  packaging: { label: '实拍包装与动效', category: 'capability' },
  'voice-audio': { label: '配音与混音', category: 'capability' },
  'custom-scene': { label: '原创创意画面', category: 'capability' },
  'ui-replica': { label: '拟真界面演示', category: 'capability' },
  'screen-capture': { label: '录屏精剪', category: 'capability' },
  review: { label: '成片自检与打磨', category: 'capability' },
  'timeline-basics': { label: '时间轴精细编辑', category: 'capability' },
  'style-packs': { label: '风格套件粗剪', category: 'capability' },
};
const MAX_FILE_BYTES = 256 * 1024;
const MAX_CHARACTERS = 40_000;
const README =
  '每个技能使用 <名称>/SKILL.md，可在同目录 references/ 放置 Markdown 参考文件。编辑后请在设置页重新加载。';
const STYLE_PACKS_DESCRIPTION =
  '风格套件：一键粗剪可用的整套主题、配乐与节奏预设。用 propose_auto_edit 的 storyboard_draft 之前读。';

// macOS 的 O_NOFOLLOW_ANY 来自 SDK，内核会一并拒绝祖先目录中的软链接。
const NO_FOLLOW = process.platform === 'darwin' ? 0x20000000 : constants.O_NOFOLLOW;

class SkillFileError extends Error {}

function assertRealPath(path: string): void {
  // 路径由固定目录与枚举到的单个文件名组成，真实路径必须与预期绝对路径相同。
  if (realpathSync.native(path) !== path) throw new SkillFileError('路径包含软链接或越界');
}

function readDirectoryIdentity(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  if (!stat) return undefined;
  if (stat.isSymbolicLink()) throw new SkillFileError('目录不能是软链接');
  if (!stat.isDirectory()) throw new SkillFileError('不是普通目录');
  assertRealPath(path);
  return stat;
}

function ensureDirectory(path: string): void {
  if (readDirectoryIdentity(path)) return;
  ensureDirectory(dirname(path));
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
  }
  if (!readDirectoryIdentity(path)) throw new SkillFileError('无法创建技能目录');
}

function readMarkdown(path: string, allowTruncation = false): string | undefined {
  const before = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  if (!before) return undefined;
  if (before.isSymbolicLink()) throw new SkillFileError('文件不能是软链接');
  if (!before.isFile() || before.nlink !== 1n) throw new SkillFileError('只允许独立普通文件');
  if (!allowTruncation && before.size > BigInt(MAX_FILE_BYTES))
    throw new SkillFileError('文件超过 256 KiB');
  assertRealPath(path);

  const fd = openSync(path, constants.O_RDONLY | NO_FOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      !opened.isFile() ||
      opened.nlink !== 1n
    ) {
      throw new SkillFileError('读取期间文件已变化，请重新加载');
    }
    assertRealPath(path);
    if (!allowTruncation && opened.size > BigInt(MAX_FILE_BYTES))
      throw new SkillFileError('文件超过 256 KiB');
    const capped = opened.size > BigInt(MAX_FILE_BYTES);
    const bytes = Buffer.alloc(capped ? MAX_FILE_BYTES : Number(opened.size) + 1);
    let size = 0;
    while (size < bytes.length) {
      const read = readSync(fd, bytes, size, bytes.length - size, null);
      if (!read) break;
      size += read;
    }
    if (
      size !== Math.min(Number(opened.size), MAX_FILE_BYTES) ||
      fstatSync(fd, { bigint: true }).size !== opened.size
    )
      throw new SkillFileError('读取期间文件已变化，请重新加载');
    const markdown = new TextDecoder('utf-8', { fatal: true })
      .decode(bytes.subarray(0, size), { stream: capped })
      .trim();
    if (!markdown || markdown.includes('\0')) throw new SkillFileError('Markdown 内容为空或无效');
    return capped ? markdown + '\n（已截断）' : markdown;
  } finally {
    // 无论大小、路径或编码校验是否通过，都释放本次读取的独立句柄。
    closeSync(fd);
  }
}

type Skill = { description: string; markdown: string; referencesDir?: string };
type PromptFile = 'system' | 'first-turn' | 'permission-approval' | 'permission-auto';
const FALLBACK: Record<PromptFile, string> = {
  system: '你是 Linetest 视频导演，请按需读取技能并通过工具提交修改卡。\n{{SKILLS}}',
  'first-turn': '请先读取作品大纲与导演技能目录。',
  'permission-approval': '修改卡需等待用户接受。',
  'permission-auto': '没有定稿冲突的修改卡会自动接受。',
};
const repoSkills = fileURLToPath(new URL('../../../../skills/linetest-director/', import.meta.url));

function truncate(text: string) {
  const chars = Array.from(text);
  return chars.length > MAX_CHARACTERS
    ? chars.slice(0, MAX_CHARACTERS).join('') + '\n（已截断）'
    : text;
}

function parseSkill(markdown: string, directory: string): Skill {
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(markdown);
  if (!header) throw new SkillFileError('缺少有效的 frontmatter');
  const fields = new Map<string, string>();
  const lines = (header[1] ?? '').split(/\r?\n/u);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const field = /^([\w-]+):(?:\s+(.*))?$/u.exec(line);
    if (!field?.[1] || fields.has(field[1])) throw new SkillFileError('frontmatter 字段格式错误');
    let value = field[2]?.trim() ?? '';
    const continuation: string[] = [];
    while (i + 1 < lines.length && /^\s/u.test(lines[i + 1] ?? ''))
      continuation.push(lines[++i]?.trim() ?? '');
    if (!['name', 'description'].includes(field[1])) continue;
    if (/^[>|][-+]?$/u.test(value)) value = continuation.join(' ');
    else if (continuation.length) value = [value, ...continuation].join(' ');
    if (value.startsWith('"')) {
      try {
        value = JSON.parse(value) as string;
      } catch {
        throw new SkillFileError('frontmatter 引号格式错误');
      }
    } else if (value.startsWith("'")) {
      if (!/^'(?:[^']|'')*'$/u.test(value)) throw new SkillFileError('frontmatter 引号格式错误');
      value = value.slice(1, -1).replaceAll("''", "'");
    } else if (/^[{}[\]&*!]|:\s/u.test(value)) throw new SkillFileError('frontmatter 需要文本值');
    fields.set(field[1], value.trim());
  }
  const description = fields.get('description');
  if (fields.get('name') !== directory || !description)
    throw new SkillFileError('frontmatter 需要与目录同名的 name 和有效 description');
  return { description, markdown: truncate(markdown.slice(header[0].length).trim()) };
}

/** 技能目录与提示词在启动和显式重载时从磁盘加载。坏文件单独记入设置页警告。 */
export class DirectorSkillsLoader {
  private readonly builtinDir: string;
  private readonly overridesDir: string;
  private skills = new Map<string, Skill>();
  private prompts = new Map<PromptFile, string>();
  private state: DirectorSkillsState;
  constructor(
    private readonly options: { builtinDir?: string; overridesDir?: string; now?: () => Date } = {},
  ) {
    this.builtinDir = resolve(options.builtinDir ?? repoSkills);
    this.overridesDir = options.overridesDir ? resolve(options.overridesDir) : '';
    this.state = DirectorSkillsStateSchema.parse({ overridesDir: this.overridesDir });
  }
  reload(): DirectorSkillsState {
    const errors: string[] = [];
    const scan = <T>(label: string, fn: () => T) => {
      try {
        return fn();
      } catch (error) {
        errors.push(
          label +
            '：' +
            (error instanceof SkillFileError ? error.message : '无法读取或内容格式错误'),
        );
        return undefined;
      }
    };
    const entries = (dir: string) =>
      readDirectoryIdentity(dir)
        ? readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
            a.name.localeCompare(b.name, 'en'),
          )
        : [];
    const skills = new Map<string, Skill>();
    const scanSkills = (dir: string) => {
      for (const entry of scan(dir, () => entries(dir)) ?? []) {
        if (entry.name === 'prompts' || (!entry.isDirectory() && !entry.isSymbolicLink())) continue;
        scan(entry.name, () => {
          const root = join(dir, entry.name);
          readDirectoryIdentity(root);
          const markdown = readMarkdown(join(root, 'SKILL.md'), true);
          if (markdown === undefined) throw new SkillFileError('缺少 SKILL.md');
          skills.set(entry.name, {
            ...parseSkill(markdown, entry.name),
            referencesDir: join(root, 'references'),
          });
        });
      }
    };
    scanSkills(this.builtinDir);
    skills.set('style-packs', {
      description: STYLE_PACKS_DESCRIPTION,
      markdown: truncate(JSON.stringify(DIRECTOR_PACK_CATALOG, null, 2)),
    });
    const builtins = new Map(skills);
    if (this.overridesDir) {
      const legacy = join(dirname(this.overridesDir), 'linetest-video-director', 'custom');
      for (const entry of scan(legacy, () => entries(legacy)) ?? []) {
        if (!entry.name.endsWith('.md') || entry.name.length <= 3) continue;
        scan(entry.name, () => {
          const text = readMarkdown(join(legacy, entry.name), true);
          if (text)
            skills.set(entry.name.slice(0, -3), {
              description: /^ {0,3}# +(.+)$/mu.exec(text)?.[1]?.trim() || '用户自定义偏好',
              markdown: truncate(text),
            });
        });
      }
      scanSkills(this.overridesDir);
    }
    const prompts = new Map<PromptFile, string>();
    for (const file of Object.keys(FALLBACK) as PromptFile[]) {
      const prompt = scan('prompts/' + file + '.md', () => {
        const value = readMarkdown(join(this.builtinDir, 'prompts', file + '.md'));
        if (!value) throw new SkillFileError('提示词缺失，已使用内置短提示');
        return value;
      });
      prompts.set(file, prompt ?? FALLBACK[file]);
    }
    this.skills = skills;
    this.prompts = prompts;
    const categoryOrder: Record<DirectorSkillSummary['category'], number> = {
      genre: 0,
      capability: 1,
      custom: 2,
    };
    const availableSkills: DirectorSkillSummary[] = [...skills.entries()]
      .map(([id, skill]) => {
        const meta = BUILTIN_SKILL_META[id];
        const isCustom = !builtins.has(id);
        return {
          id,
          label: meta?.label ?? id,
          description: skill.description,
          category: isCustom ? ('custom' as const) : (meta?.category ?? 'capability'),
        };
      })
      .sort(
        (a, b) =>
          categoryOrder[a.category] - categoryOrder[b.category] ||
          a.label.localeCompare(b.label, 'zh-CN'),
      );
    this.state = DirectorSkillsStateSchema.parse({
      overridesDir: this.overridesDir,
      overriddenTopics: [...builtins]
        .filter(([name, skill]) => skills.get(name) !== skill)
        .map(([name]) => name),
      customSkills: [...skills.keys()].filter((name) => !builtins.has(name)),
      availableSkills,
      errors,
      lastReloadedAt: (this.options.now?.() ?? new Date()).toISOString(),
    });
    return this.getState();
  }
  getState(): DirectorSkillsState {
    const state = DirectorSkillsStateSchema.parse(this.state);
    Object.freeze(state.overriddenTopics);
    Object.freeze(state.customSkills);
    if (state.availableSkills) Object.freeze(state.availableSkills);
    Object.freeze(state.errors);
    return Object.freeze(state);
  }
  /** 文件名仅从已登记技能的 references 直接子文件中选择，读取时再次核对身份。 */
  readSkill(name?: string, file?: string): string {
    if (name === undefined)
      return [...this.skills].map(([id, s]) => id + '：' + s.description).join('\n');
    const skill = this.skills.get(name);
    if (!skill) throw new Error('未知技能：' + name);
    const directory = skill.referencesDir;
    const entries =
      directory && readDirectoryIdentity(directory)
        ? readdirSync(directory, { withFileTypes: true }).filter(
            (entry) => entry.isFile() && /^[^/\\\0]+\.md$/u.test(entry.name),
          )
        : [];
    if (file !== undefined) {
      if (!directory || !entries.some((entry) => entry.name === file))
        throw new Error('请传 references 目录内已有的独立 Markdown 文件名');
      const content = readMarkdown(join(directory, file));
      if (content === undefined) throw new Error('参考文件已移除');
      return content;
    }
    const files = entries
      .flatMap((entry) => {
        try {
          return directory && readMarkdown(join(directory, entry.name)) ? [entry.name] : [];
        } catch {
          // 引用文件单独校验，坏引用不会挡住技能正文或其他可读引用。
          return [];
        }
      })
      .sort();
    return skill.markdown + (files.length ? '\n\n参考文件\n' + files.join('\n') : '');
  }
  /** 内置通道每次启动时使用最新技能目录展开系统提示。 */
  prompt(file: PromptFile): string {
    const template = this.prompts.get(file) ?? FALLBACK[file];
    return file === 'system' ? template.replaceAll('{{SKILLS}}', () => this.readSkill()) : template;
  }
  /** 仅在用户打开目录时创建私有目录与说明，已有说明不覆盖。 */
  ensureOverridesDir(): string {
    if (!this.overridesDir) throw new SkillFileError('未指定用户技能目录');
    ensureDirectory(this.overridesDir);
    const directories: string[] = [];
    let path = this.overridesDir;
    for (;;) {
      directories.push(path);
      const parent = dirname(path);
      if (path === parent) break;
      path = parent;
    }
    directories.reverse();
    // 创建完成及交给系统文件管理器前逐级复核，已有 README 的路径也走相同校验。
    const identities = directories.map((directory) => {
      const stat = readDirectoryIdentity(directory);
      if (!stat) throw new SkillFileError('技能目录已变化，请重试');
      return { directory, dev: stat.dev, ino: stat.ino };
    });
    let fd: number | undefined;
    try {
      fd = openSync(
        join(this.overridesDir, 'README.md'),
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW,
        0o600,
      );
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
    }
    if (fd !== undefined) {
      try {
        writeFileSync(fd, README, 'utf8');
      } finally {
        closeSync(fd);
      }
    }
    for (const { directory, dev, ino } of identities) {
      const current = readDirectoryIdentity(directory);
      if (current?.dev !== dev || current.ino !== ino)
        throw new SkillFileError('技能目录已变化，请重试');
    }
    return this.overridesDir;
  }
}

/** 独立工具调用与未注入工作台的会话只读取随包资源。 */
export function builtInDirectorSkills() {
  const skills = new DirectorSkillsLoader();
  skills.reload();
  return skills;
}

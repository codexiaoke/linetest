import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { fixtureLink } from '../../domains/__tests__/fixture-link.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { DirectorSkillsLoader } from '../session/skills-loader.js';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, openSync: vi.fn(fs.openSync) };
});

let root: string, builtinDir: string, overridesDir: string, loader: DirectorSkillsLoader;
function writeSkill(dir: string, name: string, description: string, body: string) {
  const skill = join(dir, name);
  mkdirSync(skill, { recursive: true });
  writeFileSync(
    join(skill, 'SKILL.md'),
    ['---', 'name: ' + name, 'description: ' + description, '---', body].join('\n'),
  );
  return skill;
}
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-skill-')));
  builtinDir = join(root, 'builtin');
  overridesDir = join(root, 'skills', 'linetest-director');
  writeSkill(builtinDir, 'explainer', '讲解', '内置正文');
  mkdirSync(join(builtinDir, 'prompts'));
  for (const name of ['system', 'first-turn', 'permission-approval', 'permission-auto'])
    writeFileSync(
      join(builtinDir, 'prompts', name + '.md'),
      name === 'system' ? '导演\n{{SKILLS}}' : name,
    );
  loader = new DirectorSkillsLoader({ builtinDir, overridesDir });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('列内置与新增技能，用户同名覆盖，刷新删除后回到内置版本', () => {
  const legacy = join(root, 'skills', 'linetest-video-director', 'custom');
  mkdirSync(legacy, { recursive: true });
  writeFileSync(join(legacy, 'legacy.md'), '前言\n# 用户标题\n正文');
  writeFileSync(join(legacy, 'plain.md'), '旧偏好');
  writeFileSync(join(legacy, '..', 'extra-bootstrap.md'), '旧首轮');
  writeSkill(overridesDir, 'explainer', '用户讲解', '用户正文');
  writeSkill(overridesDir, 'new', '新技能', '新正文');
  const state = loader.reload();
  expect(state.errors).toEqual([]);
  expect(loader.readSkill().split('\n')).toEqual([
    'explainer：用户讲解',
    'legacy：用户标题',
    'plain：用户自定义偏好',
    'new：新技能',
  ]);
  expect(loader.readSkill('explainer')).toBe('用户正文');
  expect(loader.readSkill('plain')).toBe('旧偏好');
  expect(() => loader.readSkill('style-packs')).toThrow('未知技能');
  expect(loader.prompt('system')).toBe('导演\n' + loader.readSkill());
  expect(loader.prompt('first-turn')).toBe('first-turn');
  rmSync(join(overridesDir, 'explainer'), { recursive: true });
  loader.reload();
  expect(loader.readSkill('explainer')).toBe('内置正文');
});
it('只列出并读取 references 直接包含的普通 Markdown，换链和越界都拒绝', () => {
  const refs = join(builtinDir, 'explainer', 'references');
  mkdirSync(refs);
  writeFileSync(join(refs, 'guide.md'), '可读取');
  writeFileSync(join(root, 'outside.md'), '目录外');
  fixtureLink(join(root, 'outside.md'), join(refs, 'link.md'));
  linkSync(join(root, 'outside.md'), join(refs, 'hard.md'));
  writeFileSync(join(refs, 'ignored.txt'), '文本');
  writeFileSync(join(refs, 'bad.md'), Buffer.from([255]));
  loader.reload();
  expect(loader.readSkill('explainer')).toBe('内置正文\n\n参考文件\nguide.md');
  expect(loader.readSkill('explainer', 'guide.md')).toBe('可读取');
  for (const file of [
    '../outside.md',
    'link.md',
    'hard.md',
    'ignored.txt',
    'missing.md',
    join(root, 'outside.md'),
  ])
    expect(() => loader.readSkill('explainer', file)).toThrow();
  rmSync(refs, { recursive: true });
  fixtureLink(root, refs);
  expect(() => loader.readSkill('explainer', 'outside.md')).toThrow(/软链接/);
});
it('坏技能逐个告警、长正文截断，缺失的提示词使用中文兜底', () => {
  for (const [name, raw] of [
    ['no-header', '无头'],
    ['bad', '---\nname: bad\ndescription: [bad\n---\n正文'],
    ['missing', '---\nname: missing\n---\n正文'],
  ] as const) {
    mkdirSync(join(builtinDir, name));
    writeFileSync(join(builtinDir, name, 'SKILL.md'), raw);
  }
  writeSkill(builtinDir, 'long', '长文', '字'.repeat(110_000));
  rmSync(join(builtinDir, 'prompts', 'first-turn.md'));
  expect(loader.reload().errors).toHaveLength(4);
  expect(loader.readSkill('long')).toBe('字'.repeat(40_000) + '\n（已截断）');
  expect(loader.prompt('first-turn')).toMatch(/技能/);
  expect(() => loader.readSkill('bad')).toThrow('未知技能');
});
it('打开目录只创建一次私有说明，目录或技能文件被链接替换时拒绝', () => {
  expect(loader.ensureOverridesDir()).toBe(overridesDir);
  const readme = join(overridesDir, 'README.md');
  expect(readFileSync(readme, 'utf8')).toContain('SKILL.md');
  writeFileSync(readme, '自定义说明');
  loader.ensureOverridesDir();
  expect(readFileSync(readme, 'utf8')).toBe('自定义说明');
  const skill = writeSkill(overridesDir, 'unsafe', '用户技能', '正文');
  rmSync(join(skill, 'SKILL.md'));
  fixtureLink(readme, join(skill, 'SKILL.md'));
  expect(loader.reload().errors.join(' ')).toContain('软链接');
  rmSync(overridesDir, { recursive: true });
  fixtureLink(builtinDir, overridesDir);
  expect(() => loader.ensureOverridesDir()).toThrow('软链接');
});

it.each(['symlink', 'directory'])('创建 README 期间祖先被换成 %s 时拒绝交接路径', (replacement) => {
  loader.ensureOverridesDir();
  const moved = join(root, 'moved');
  const config = join(root, 'skills');
  vi.mocked(openSync).mockImplementationOnce(() => {
    renameSync(config, moved);
    if (replacement === 'symlink') fixtureLink(moved, config);
    else mkdirSync(overridesDir, { recursive: true });
    // 模拟 README 已存在的竞态，仍应在返回前检查目录身份。
    throw Object.assign(new Error('已有 README'), { code: 'EEXIST' });
  });
  expect(() => loader.ensureOverridesDir()).toThrow(/目录不能是软链接|技能目录已变化/u);
});

it('读取参考文件兼容 references/ 前缀，并在缺失时列出可用文件名', () => {
  const dir = writeSkill(builtinDir, 'guide', '指南', '正文');
  mkdirSync(join(dir, 'references'), { recursive: true });
  writeFileSync(join(dir, 'references', 'recipes.md'), '配方内容');
  loader.reload();
  expect(loader.readSkill('guide', 'references/recipes.md')).toBe('配方内容');
  expect(() => loader.readSkill('guide', 'missing.md')).toThrow(/recipes\.md/u);
});

it('复查短版只对内置技能生效，旧目录及用户覆盖沿用完整正文', () => {
  const dir = writeSkill(builtinDir, 'film-review', '审片', '完整方法');
  loader.reload();
  expect(loader.readFilmReview(true)).toBe('完整方法');
  mkdirSync(join(dir, 'references'));
  writeFileSync(join(dir, 'references', 'recheck.md'), '复查方法');
  loader.reload();
  expect(loader.readFilmReview(true)).toBe('复查方法');
  expect(loader.readFilmReview(false)).toContain('完整方法');
  writeSkill(overridesDir, 'film-review', '用户审片', '我的方法');
  loader.reload();
  expect(loader.readFilmReview(true)).toBe('我的方法');
});

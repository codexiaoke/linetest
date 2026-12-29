import { globSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { beforeAll, expect, it, vi } from 'vitest';
import { publicToolError, publicToolField } from '../../../acp-bridge/tool-output.js';
import { SessionLog, WorkRepository } from '../../domains/work/index.js';
import { repoRoot } from '../../infra/app-paths.js';
import { coreDomain } from '../../infra/ports.js';
import { ToolDispatcher, type DirectorWorkPort } from '../runtime/index.js';
import { compactContent } from '../runtime/tool-content.js';
import { builtInDirectorSkills } from '../session/skills-loader.js';

const skills = builtInDirectorSkills();
const signal = new AbortController().signal;
const secret = 'sk-synthetic-test-key';
const executeVideoTool = vi.fn<DirectorWorkPort['executeVideoTool']>();
let dispatcher: ToolDispatcher;

beforeAll(() => {
  const root = mkdtempSync(join(tmpdir(), 'lt-skill-output-'));
  const repo = WorkRepository.create(root, coreDomain.create('工具回执', '16:9'));
  const log = new SessionLog(repo.index, () => {});
  const work: DirectorWorkPort = {
    workDirectory: root,
    log,
    skills,
    getActiveConversationId: () => log.state.activeConversationId,
    getPermissionMode: () => 'approval_required',
    getWebResearchConfig: () => ({ enabled: false }),
    getWorkStateDigest: () => '',
    isDisclosureAccepted: () => true,
    readTranscript: () => undefined,
    saveTranscript: () => {},
    deleteTranscript: () => {},
    resolveTurnReferences: () => ({ text: '', references: [] }),
    listPluginTools: () => [],
    executeVideoTool,
  };
  dispatcher = new ToolDispatcher(work, log.createConversation(), (text) =>
    text.replaceAll(secret, '[已隐藏]'),
  );
  return () => {
    repo.close();
    rmSync(root, { recursive: true, force: true });
  };
});

it('逐份读取内置技能和全部参考文件，保留完整正文', async () => {
  const files = globSync(['*/SKILL.md', '*/references/*.md'], {
    cwd: join(repoRoot(), 'skills', 'linetest-director'),
  });
  expect(files).toEqual(
    expect.arrayContaining([
      join('custom-scene', 'SKILL.md'),
      join('custom-scene', 'references', 'styles.md'),
      join('music-mv', 'SKILL.md'),
      join('music-mv', 'references', 'craft.md'),
      join('ui-replica', 'references', 'recipes.md'),
    ]),
  );
  expect(skills.getState().availableSkills).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: 'film-review', label: '独立审片', category: 'capability' }),
      expect.objectContaining({ id: 'music-mv', label: '音乐 MV', category: 'genre' }),
    ]),
  );
  for (const path of files) {
    const [name, , file] = path.split(sep);
    const markdown = skills.readSkill(name, file);
    executeVideoTool.mockResolvedValueOnce({ markdown });
    const args = { skill: file ? { name, file } : name };
    const result = await dispatcher.dispatch({ name: 'inspect_work', args, callId: path }, signal);
    expect(result.isError, path).toBe(false);
    expect(result.content, path).toEqual([{ type: 'text', text: markdown }]);
    expect(JSON.stringify(result.content), path).not.toContain('已隐藏本地路径');
  }
});

it('技能、画面源码和文稿保留路径示例与正则，仍清除密钥', async () => {
  const body = '/regex/g <image href="a"/> /usr/bin/node C:\\Program Files ' + secret;
  const clean = body.replace(secret, '[已隐藏]');
  for (const key of ['markdown', 'source', 'documentText']) {
    expect(publicToolField(key, body)).toBe(body);
    const media = key === 'documentText';
    const name = media ? 'inspect_media' : 'inspect_work';
    const args = media ? { assetId: 'a' } : { path: 'scenes/example.ts' };
    const output = (text: string) =>
      key === 'source' ? { sceneSource: { source: text } } : { [key]: text };
    executeVideoTool.mockResolvedValueOnce(output(body));
    const result = await dispatcher.dispatch({ name, args, callId: key }, signal);
    expect(result.isError).toBe(false);
    const text = key === 'markdown' ? clean : JSON.stringify(output(clean));
    expect(result.content).toEqual([{ type: 'text', text }]);
  }
});

it('插件回执不能通过正文同名字段绕过路径脱敏', () => {
  const path = '/Users/secret/file.ts';
  const value = { nested: [{ markdown: path, source: path, documentText: path }] };
  const output = JSON.stringify(compactContent(value, (text) => text));
  expect(output).not.toContain('secret');
  expect(output).toContain('已隐藏本地路径');
});

const hidden = '工具调用失败，请检查本地文件和服务配置';
it.each([
  ['ctx is not defined', 'ctx is not defined'],
  ['syntax ' + secret, 'syntax [已隐藏]'],
  ['读自/Users/secret/file.ts', hidden],
  ['C:\\Users\\secret\\a.ts', hidden],
  ['\\\\server\\share\\secret\\a.ts', hidden],
])('跨 V8 上下文的错误保留诊断并隐藏路径和密钥 %s', async (message, text) => {
  const error: unknown = runInContext(
    'new ReferenceError(' + JSON.stringify(message) + ')',
    createContext(Object.create(null)),
  );
  expect(error).not.toBeInstanceOf(Error);
  executeVideoTool.mockRejectedValueOnce(error);
  const result = await dispatcher.dispatch(
    { name: 'write_scene', args: { code: 'render' }, callId: message },
    signal,
  );
  expect(result.isError).toBe(true);
  expect(result.content).toEqual([{ type: 'text', text }]);
});

it('诊断区分本地绝对路径、URL、XML、正则与普通转义', () => {
  for (const message of [
    'file:/tmp/x',
    'file:///Users/a/b',
    'D:/secret/a.txt',
    '读自/Users/demo/scene.ts',
    "打开 '\\\\server\\share\\private-user\\a.png'",
    '失败 /private/tmp/秘密',
    '授权文件：/Users/demo/My Files/授权.pdf',
    '/home/private-user/a.ts',
    '访问 /etc',
    '命令 /usr/bin/node',
  ]) {
    expect(publicToolError(new Error(message)), message).toBe(hidden);
    expect(publicToolField('message', message)).toBe('本地文件或服务异常');
  }
  for (const message of [
    '<image href="a"/>',
    '替换 /[&<>"\']/g',
    '匹配 /[^\\\\/]+$/',
    '转义 \\\\n',
    'https://example.org/home/api',
  ]) {
    expect(publicToolError(new Error(message)), message).toBe(message);
    expect(publicToolField('summary', message)).toBe(message);
  }
  expect(publicToolError({ message: '诊断' })).toBe('诊断');
  expect(publicToolError('字符串异常')).toBe('字符串异常');
  for (const error of [null, new Error(' '), { message: 1 }, '  '])
    expect(publicToolError(error)).toBe('工具调用失败');
});

it('内置导演完整收到每项时间轴未知字段和修正提示', async () => {
  const ops = Array.from({ length: 7 }, () => ({
    op: 'update_clip',
    clipId: 'bgm-test',
    fadeOutSec: 2,
  }));
  const result = await dispatcher.dispatch(
    { name: 'edit_timeline', args: { ops }, callId: 'fade' },
    signal,
  );
  expect(result.isError).toBe(true);
  const block = result.content[0];
  if (block?.type !== 'text') throw Error('缺少错误文本');
  for (const index of ops.keys())
    expect(block.text).toContain('ops[' + index + ']：update_clip 不支持字段：fadeOutSec。');
  expect(
    block.text.split('底乐淡入淡出请用 {"op":"set_audio","bgm":{"fadeInSec":…,"fadeOutSec":…}}。'),
  ).toHaveLength(8);
});

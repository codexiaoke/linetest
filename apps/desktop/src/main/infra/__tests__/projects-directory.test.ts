import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { fixtureLink } from '../../domains/__tests__/fixture-link.js';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppConfigStore } from '../config/config-store.js';
import {
  allocateWorkDirectory,
  defaultProjectsDirectory,
  isTemporaryLocation,
  preparePickerDefaultPath,
  type TemporaryLocationDecision,
} from '../config/projects-directory.js';
import { WorkbenchHostController } from '../../workbench/workbench-controller.js';

let root: string;
let config: AppConfigStore;
let host: WorkbenchHostController | undefined;

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-projects-dir-')));
  config = new AppConfigStore(join(root, 'config'));
});

afterEach(async () => {
  try {
    await host?.close();
  } finally {
    host = undefined;
    rmSync(root, { recursive: true, force: true });
  }
});

describe('作品库路径与临时目录保护辅助函数', () => {
  it('默认作品库路径指向 ~/Movies/Linetest', () => {
    expect(defaultProjectsDirectory('/Users/synthetic')).toBe(
      join('/Users/synthetic', 'Movies', 'Linetest'),
    );
    expect(defaultProjectsDirectory()).toBe(join(homedir(), 'Movies', 'Linetest'));
  });

  it('preparePickerDefaultPath 新建时递归创建目录，打开时目录不存在则返回 undefined', () => {
    const missing = join(root, 'nested', 'library');
    expect(preparePickerDefaultPath(missing, 'open')).toBeUndefined();
    expect(existsSync(missing)).toBe(false);

    expect(preparePickerDefaultPath(missing, 'create')).toBe(missing);
    expect(existsSync(missing)).toBe(true);
    expect(preparePickerDefaultPath(missing, 'open')).toBe(missing);

    // 指向普通文件时应拒绝作为目录 defaultPath。
    const regularFile = join(root, 'not-a-dir');
    writeFileSync(regularFile, 'x');
    expect(preparePickerDefaultPath(regularFile, 'open')).toBeUndefined();
    expect(preparePickerDefaultPath(regularFile, 'create')).toBeUndefined();
  });

  it('isTemporaryLocation 结合 realpath 与 os.tmpdir() 拦截临时目录及软链接', () => {
    const customTmp = join(root, 'custom-tmp');
    const persistent = join(root, 'persistent');
    mkdirSync(customTmp, { recursive: true });
    mkdirSync(persistent, { recursive: true });
    const linkToTmp = join(persistent, 'link-to-tmp');
    fixtureLink(customTmp, linkToTmp);

    expect(isTemporaryLocation('/tmp/demo', customTmp)).toBe(true);
    expect(isTemporaryLocation(join(customTmp, 'new-work'), customTmp)).toBe(true);
    expect(isTemporaryLocation(join(linkToTmp, 'future-work'), customTmp)).toBe(true);
    expect(isTemporaryLocation('/Users/synthetic/Movies/Linetest', customTmp)).toBe(false);
  });

  it('allocateWorkDirectory 清理非法字符并按序号去重', () => {
    const library = join(root, 'library');
    const fixedNow = new Date(2026, 11, 15, 9, 30);
    const first = allocateWorkDirectory(library, '青岛/海边:Vlog', fixedNow);
    expect(first).toBe(join(library, '青岛-海边-Vlog'));
    mkdirSync(first, { recursive: true });
    const second = allocateWorkDirectory(library, '青岛/海边:Vlog', fixedNow);
    expect(second).toBe(join(library, '青岛-海边-Vlog-2'));

    const fallback = allocateWorkDirectory(library, '   ', fixedNow);
    expect(fallback).toBe(join(library, 'work-20261215-093000'));
  });
});

describe('WorkbenchHostController 默认作品库与临时目录保护', () => {
  it('projectsDirectory 缺省时快照返回默认路径 ~/Movies/Linetest', () => {
    host = new WorkbenchHostController({ config });
    expect(host.getSnapshot().projectsDirectory).toBe(defaultProjectsDirectory());
  });

  it('选择框返回临时目录时弹出确认框，选「重新选择」后使用第二次选择的目录创建作品', async () => {
    const firstDir = join(root, 'first-temp-pick');
    const secondDir = join(root, 'second-pick');
    const chooseDirectory = vi
      .fn<(action?: 'create_work' | 'open_work') => Promise<string | undefined>>()
      .mockResolvedValueOnce(firstDir)
      .mockResolvedValueOnce(secondDir);
    const confirmTemporaryLocation = vi
      .fn<(dir: string) => Promise<TemporaryLocationDecision>>()
      .mockResolvedValueOnce('reselect')
      .mockResolvedValueOnce('proceed');
    host = new WorkbenchHostController({ config, chooseDirectory, confirmTemporaryLocation });

    await host.dispatch({ type: 'create_work', title: '重选作品' });

    expect(chooseDirectory.mock.calls).toEqual([['create_work'], ['create_work']]);
    expect(confirmTemporaryLocation.mock.calls).toEqual([[firstDir], [secondDir]]);
    expect(existsSync(firstDir)).toBe(false);
    expect(existsSync(join(secondDir, 'linetest.json'))).toBe(true);
    const view = host.getSnapshot().view;
    expect(view.status).toBe('base');
    if (view.status === 'base') expect(view.workDirectory).toBe(secondDir);
  });

  it('临时目录确认框选「重新选择」后取消选择框，或直接取消确认框，均中止创建', async () => {
    const pickedDir = join(root, 'aborted-pick');
    const chooseDirectory = vi
      .fn<(action?: 'create_work' | 'open_work') => Promise<string | undefined>>()
      .mockResolvedValueOnce(pickedDir)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(pickedDir);
    const confirmTemporaryLocation = vi
      .fn<(dir: string) => Promise<TemporaryLocationDecision>>()
      .mockResolvedValueOnce('reselect')
      .mockResolvedValueOnce('cancel');
    host = new WorkbenchHostController({ config, chooseDirectory, confirmTemporaryLocation });

    await host.dispatch({ type: 'create_work', title: '取消重选' });
    expect(host.getSnapshot().view.status).toBe('empty');
    expect(existsSync(pickedDir)).toBe(false);

    await host.dispatch({ type: 'create_work', title: '取消确认' });
    expect(host.getSnapshot().view.status).toBe('empty');
    expect(existsSync(pickedDir)).toBe(false);
    expect(chooseDirectory).toHaveBeenCalledTimes(3);
  });

  it('新建课程通过选择框选到临时目录时同样提示确认，支持重新选择', async () => {
    const firstCourse = join(root, 'course-first');
    const secondCourse = join(root, 'course-second');
    mkdirSync(secondCourse);
    const chooseCourseDirectory = vi
      .fn<(action: 'create_course' | 'open_course') => Promise<string | undefined>>()
      .mockResolvedValueOnce(firstCourse)
      .mockResolvedValueOnce(secondCourse);
    const confirmTemporaryLocation = vi
      .fn<(dir: string) => Promise<TemporaryLocationDecision>>()
      .mockResolvedValueOnce('reselect')
      .mockResolvedValueOnce('proceed');
    host = new WorkbenchHostController({
      config,
      chooseCourseDirectory,
      confirmTemporaryLocation,
    });

    await host.dispatch({ type: 'create_course', title: '系统原理课' });

    expect(chooseCourseDirectory.mock.calls).toEqual([['create_course'], ['create_course']]);
    expect(confirmTemporaryLocation.mock.calls).toEqual([[firstCourse], [secondCourse]]);
    expect(existsSync(firstCourse)).toBe(false);
    expect(host.getSnapshot().course?.courseDirectory).toBe(secondCourse);
  });

  it('程序化传入 req.directory 新建作品/课程或打开现有作品时，不触发临时目录确认框', async () => {
    const workDir = join(root, 'direct-work');
    const courseDir = join(root, 'direct-course');
    mkdirSync(courseDir);
    const chooseDirectory = vi.fn(async () => workDir);
    const confirmTemporaryLocation = vi.fn(
      async (): Promise<TemporaryLocationDecision> => 'cancel',
    );
    host = new WorkbenchHostController({ config, chooseDirectory, confirmTemporaryLocation });

    await host.dispatch({ type: 'create_work', title: '程序化作品', directory: workDir });
    await host.dispatch({ type: 'create_course', title: '程序化课程', directory: courseDir });
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work' });

    expect(confirmTemporaryLocation).not.toHaveBeenCalled();
    expect(chooseDirectory).toHaveBeenCalledExactlyOnceWith('open_work');
    expect(host.getSnapshot().view.status).toBe('base');
  });

  it('choose_projects_directory 原子写入合法目录，并拒绝系统临时目录与软链接', async () => {
    const syntheticLibrary = '/Users/synthetic/Movies/LinetestLibrary';
    const tempSymlink = join(root, 'symlink-to-tmp');
    fixtureLink(tmpdir(), tempSymlink);
    const legacy = '{"uiTheme":"light"}';
    mkdirSync(config.configDir, { recursive: true });
    writeFileSync(config.path, legacy);
    const previous = join(config.configDir, 'previous.json');
    linkSync(config.path, previous);

    const chooseProjectsDirectory = vi
      .fn<() => Promise<string | undefined>>()
      .mockResolvedValueOnce('/tmp/bad-library')
      .mockResolvedValueOnce(join(root, 'inside-tmpdir'))
      .mockResolvedValueOnce(join(tempSymlink, 'via-link'))
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(syntheticLibrary);
    host = new WorkbenchHostController({ config, chooseProjectsDirectory });
    const seen = vi.fn();
    const unsubscribe = host.subscribe(({ projectsDirectory }) => seen(projectsDirectory));

    try {
      await expect(host.dispatch({ type: 'choose_projects_directory' })).rejects.toThrow(
        '临时目录',
      );
      await expect(host.dispatch({ type: 'choose_projects_directory' })).rejects.toThrow(
        '临时目录',
      );
      await expect(host.dispatch({ type: 'choose_projects_directory' })).rejects.toThrow(
        '临时目录',
      );
      expect(config.read().projectsDirectory).toBeUndefined();
      expect(seen).not.toHaveBeenCalled();

      // 用户取消选择框时静默返回且不改配置。
      await host.dispatch({ type: 'choose_projects_directory' });
      expect(config.read().projectsDirectory).toBeUndefined();
      expect(seen).not.toHaveBeenCalled();

      // 合法目录原子替换落盘并广播新路径。
      await host.dispatch({ type: 'choose_projects_directory' });
      expect(config.read()).toMatchObject({
        uiTheme: 'light',
        projectsDirectory: syntheticLibrary,
      });
      expect(readFileSync(previous, 'utf8')).toBe(legacy);
      if (process.platform !== 'win32') expect(statSync(config.path).mode & 0o777).toBe(0o600);
      expect(host.getSnapshot().projectsDirectory).toBe(syntheticLibrary);
      expect(seen).toHaveBeenCalledExactlyOnceWith(syntheticLibrary);
    } finally {
      unsubscribe();
    }
  });

  it('create_work 传 useDefaultLibrary 时在默认作品库自动建目录，不弹出目录选择器', async () => {
    const library = join(root, 'auto-library');
    config.write({ ...config.read(), projectsDirectory: library });
    const chooseDirectory = vi.fn(async () => undefined);
    host = new WorkbenchHostController({ config, chooseDirectory });

    await host.dispatch({
      type: 'create_work',
      title: '海边三日游',
      aspectRatio: '9:16',
      useDefaultLibrary: true,
    });

    expect(chooseDirectory).not.toHaveBeenCalled();
    const view = host.getSnapshot().view;
    expect(view.status).toBe('base');
    if (view.status === 'base') {
      const expectedDir = join(library, '海边三日游');
      expect(view.workDirectory).toBe(expectedDir);
      expect(view.work.aspectRatio).toBe('9:16');
      expect(existsSync(join(expectedDir, 'linetest.json'))).toBe(true);
    }
  });
});

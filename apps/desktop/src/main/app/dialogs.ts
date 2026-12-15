import { lstatSync, realpathSync } from 'node:fs';
import { dialog, shell, type BrowserWindow } from 'electron';
import { SafeExternalUrlSchema } from '@linetest/contracts';
import { COVER_IMAGE_EXTENSIONS } from '../domains/work/index.js';
import {
  preparePickerDefaultPath,
  type TemporaryLocationDecision,
} from '../infra/config/projects-directory.js';

const COMPOSER_FILE_EXTENSIONS = [
  'mp4',
  'mov',
  'webm',
  'mkv',
  'm4v',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'mp3',
  'wav',
  'm4a',
  'aac',
  'flac',
  'ogg',
  'md',
  'markdown',
  'txt',
  'srt',
  'vtt',
  'json',
  'csv',
];

const templatePackFilters = [{ name: 'Linetest 模板包', extensions: ['ltpack'] }];

// 包名来自自由文本，只能建议单个文件名，不能改变原生对话框的起始目录。
function templatePackFileName(name: string) {
  const stem = name
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, '')
    .trim()
    .replace(/(?:\.ltpack)+$/i, '')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!stem || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(stem)) return '模板包.ltpack';
  return stem + '.ltpack';
}

/** 桌面原生文件选择、外部链接与确认弹窗工厂的运行依赖。 */
export interface DesktopHostDialogsDeps {
  readonly getProjectsDirectory: () => string;
  readonly ensureWorkbenchWindow: () => Promise<BrowserWindow | undefined>;
  readonly isQuitting: () => boolean;
}

/** 构造注入给工作台宿主的原生系统文件框、外链打开器与确认对话框集合。 */
export function createDesktopHostDialogs(deps: DesktopHostDialogsDeps) {
  return {
    openExternalUrl: (url: string) => shell.openExternal(SafeExternalUrlSchema.parse(url)),
    openPathInExplorer: async (directory: string) => {
      if (
        !lstatSync(directory, { throwIfNoEntry: false })?.isDirectory() ||
        realpathSync.native(directory) !== directory
      ) {
        throw new Error('技能目录已变化，请重试');
      }
      const error = await shell.openPath(directory);
      if (error) throw new Error(error);
    },
    revealFileInExplorer: async (filePath: string) => {
      if (!lstatSync(filePath, { throwIfNoEntry: false })?.isFile()) {
        throw new Error('导出的视频文件不存在');
      }
      shell.showItemInFolder(filePath);
    },
    chooseTemplatePackImportPath: async () => {
      const result = await dialog.showOpenDialog({
        title: '导入模板包 (.ltpack)',
        properties: ['openFile'],
        filters: templatePackFilters,
      });
      return result.canceled ? undefined : result.filePaths[0];
    },
    chooseTemplatePackExportPath: async (defaultName: string) => {
      const result = await dialog.showSaveDialog({
        title: '导出模板包 (.ltpack)',
        defaultPath: templatePackFileName(defaultName),
        filters: templatePackFilters,
      });
      return result.canceled ? undefined : result.filePath;
    },
    chooseCoverImageFile: async () => {
      const result = await dialog.showOpenDialog({
        title: '选择作品封面图片',
        properties: ['openFile'],
        filters: [{ name: '图片文件 (PNG / JPG / WebP)', extensions: COVER_IMAGE_EXTENSIONS }],
      });
      return result.canceled ? undefined : result.filePaths[0];
    },
    chooseComposerFiles: async (mode: 'files' | 'folder') => {
      const result = await dialog.showOpenDialog({
        title: mode === 'folder' ? '关联本地素材文件夹' : '选择素材或参考文稿',
        properties:
          mode === 'folder'
            ? ['openDirectory', 'multiSelections']
            : ['openFile', 'multiSelections'],
        ...(mode === 'files'
          ? { filters: [{ name: '素材与参考文稿', extensions: COMPOSER_FILE_EXTENSIONS }] }
          : {}),
      });
      return result.canceled ? [] : result.filePaths;
    },
    chooseDirectory: (action?: 'create_work' | 'open_work') =>
      chooseManagedDirectory(
        deps.getProjectsDirectory(),
        action !== 'open_work',
        action !== 'open_work' ? '选择新作品的目录' : '打开作品目录',
      ),
    chooseCourseDirectory: (action: 'create_course' | 'open_course') =>
      chooseManagedDirectory(
        deps.getProjectsDirectory(),
        action === 'create_course',
        action === 'create_course' ? '选择新课程的目录' : '打开课程目录',
      ),
    chooseLocalModelDirectory: () =>
      chooseManagedDirectory(undefined, false, '选择本机语音模型目录'),
    chooseModelsDirectory: () => chooseManagedDirectory(undefined, true, '选择本机模型库目录'),
    chooseProjectsDirectory: () => chooseProjectsRoot(deps.getProjectsDirectory()),
    confirmInterruptWork: (work: { title: string; reasons: string[] }) =>
      confirmWorkInterruption(deps, work),
    confirmTemporaryLocation,
  };
}

async function chooseManagedDirectory(
  projectsDirectory: string | undefined,
  create: boolean,
  title: string,
): Promise<string | undefined> {
  const defaultPath =
    projectsDirectory && preparePickerDefaultPath(projectsDirectory, create ? 'create' : 'open');
  const result = await dialog.showOpenDialog({
    title,
    ...(defaultPath ? { defaultPath } : {}),
    properties: create ? ['openDirectory', 'createDirectory'] : ['openDirectory'],
  });
  return result.canceled ? undefined : result.filePaths[0];
}

async function chooseProjectsRoot(projectsDirectory: string): Promise<string | undefined> {
  const defaultPath = preparePickerDefaultPath(projectsDirectory, 'open');
  const result = await dialog.showOpenDialog({
    title: '选择默认作品库目录',
    ...(defaultPath ? { defaultPath } : {}),
    properties: ['openDirectory', 'createDirectory'],
  });
  return result.canceled ? undefined : result.filePaths[0];
}

async function confirmWorkInterruption(
  deps: DesktopHostDialogsDeps,
  work: { title: string; reasons: string[] },
): Promise<'stay' | 'interrupt'> {
  const window = await deps.ensureWorkbenchWindow();
  if (deps.isQuitting() || !window || window.isDestroyed()) return 'stay';
  const heading = `《${work.title}》还没做完`;
  const message = work.reasons.join('\n');
  const restart = [
    work.reasons.some((reason) => reason.includes('导出')) && '导出',
    work.reasons.some((reason) => reason.includes('录屏')) && '录屏',
  ].filter(Boolean);
  const detail = restart.length
    ? `切换后这些会被中断，${restart.join('和')}需要重新开始。`
    : '切换后这些会被中断。';
  // macOS 原生对话框不显示标题栏，改用主消息展示作品标题。
  const result = await dialog.showMessageBox(window, {
    type: 'warning',
    title: heading,
    message: process.platform === 'darwin' ? heading : message,
    detail: process.platform === 'darwin' ? `${message}\n\n${detail}` : detail,
    buttons: ['留下', '中断并切换'],
    defaultId: 0,
    cancelId: 0,
  });
  return result.response === 1 ? 'interrupt' : 'stay';
}

async function confirmTemporaryLocation(directory: string): Promise<TemporaryLocationDecision> {
  const result = await dialog.showMessageBox({
    type: 'warning',
    title: '临时目录提醒',
    message: '该位置是系统临时目录，可能被系统自动清理，导致作品丢失',
    detail: `当前目录：${directory}\n建议重新选择默认作品库或其他持久目录。`,
    buttons: ['重新选择', '仍然在此创建'],
    defaultId: 0,
    cancelId: 0,
  });
  return result.response === 1 ? 'proceed' : 'reselect';
}

import { expect, it, vi } from 'vitest';
import { createDesktopHostDialogs } from '../dialogs.js';

const dialog = vi.hoisted(() => ({ showOpenDialog: vi.fn(), showSaveDialog: vi.fn() }));
vi.mock('electron', () => ({ dialog, shell: {} }));

const dialogs = createDesktopHostDialogs({
  getProjectsDirectory: () => '',
  ensureWorkbenchWindow: async () => undefined,
  isQuitting: () => false,
});
const filters = [{ name: 'Linetest 模板包', extensions: ['ltpack'] }];

it('模板包只允许单选，导入导出均以系统取消标记为准', async () => {
  const path = '/chosen/team.ltpack';
  dialog.showOpenDialog
    .mockResolvedValueOnce({ canceled: false, filePaths: [path] })
    .mockResolvedValueOnce({ canceled: true, filePaths: [path] });
  await expect(dialogs.chooseTemplatePackImportPath()).resolves.toBe(path);
  expect(dialog.showOpenDialog).toHaveBeenCalledWith({
    title: '导入模板包 (.ltpack)',
    properties: ['openFile'],
    filters,
  });
  await expect(dialogs.chooseTemplatePackImportPath()).resolves.toBeUndefined();
  dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: path });
  await expect(dialogs.chooseTemplatePackExportPath('团队')).resolves.toBeUndefined();
});

it.each([
  ['团队视觉', '团队视觉.ltpack'],
  ['../片头\\片尾:*?"<>|\n.LTPACK', '片头片尾.ltpack'],
  ['模板.ltpack.ltpack', '模板.ltpack'],
  ['.../..', '模板包.ltpack'],
  ['CON', '模板包.ltpack'],
])('导出建议名只保留安全文件名和一个扩展名 %s', async (name, defaultPath) => {
  const path = '/chosen/export.ltpack';
  dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: path });
  await expect(dialogs.chooseTemplatePackExportPath(name)).resolves.toBe(path);
  expect(dialog.showSaveDialog).toHaveBeenLastCalledWith({
    title: '导出模板包 (.ltpack)',
    defaultPath,
    filters,
  });
});

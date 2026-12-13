import { expect, it } from 'vitest';
import { appMenuTemplate } from '../app-menu.js';

function labels(packaged: boolean) {
  return appMenuTemplate('Linetest', packaged).flatMap((menu) => [
    String(menu.label),
    ...(Array.isArray(menu.submenu) ? menu.submenu : []).map((item) => item.label ?? item.type),
  ]);
}

it('macOS 菜单全部中文，保留系统编辑角色，正式版不出现重新载入和开发者工具', () => {
  const template = appMenuTemplate('Linetest', true);
  expect(template.map((menu) => menu.label)).toEqual(['Linetest', '文件', '编辑', '显示', '窗口']);
  const edit = template.find((menu) => menu.label === '编辑')?.submenu;
  expect(Array.isArray(edit) && edit.map((item) => item.role)).toEqual(
    expect.arrayContaining(['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll']),
  );
  const all = labels(true);
  expect(all.filter((label) => /^[A-Za-z ]+$/.test(label ?? '') && label !== 'separator')).toEqual([
    'Linetest',
  ]);
  expect(all).not.toContain('重新载入');
  expect(all).not.toContain('开发者工具');
  expect(labels(false)).toContain('开发者工具');
});

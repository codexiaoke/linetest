import type { MenuItemConstructorOptions } from 'electron';

/**
 * macOS 顶部菜单栏的中文模板。沿用 Electron 默认菜单的系统角色，复制、粘贴、撤销、
 * 退出等快捷键行为保持不变；正式版不提供重新载入和开发者工具，避免用户误点丢失界面状态。
 */
export function appMenuTemplate(appName: string, packaged: boolean): MenuItemConstructorOptions[] {
  const view: MenuItemConstructorOptions[] = [
    ...(packaged
      ? []
      : [
          { role: 'reload', label: '重新载入' } as const,
          { role: 'toggleDevTools', label: '开发者工具' } as const,
          { type: 'separator' } as const,
        ]),
    { role: 'resetZoom', label: '实际大小' },
    { role: 'zoomIn', label: '放大' },
    { role: 'zoomOut', label: '缩小' },
    { type: 'separator' },
    { role: 'togglefullscreen', label: '进入全屏' },
  ];
  return [
    {
      label: appName,
      submenu: [
        { role: 'about', label: '关于 ' + appName },
        { type: 'separator' },
        { role: 'services', label: '服务' },
        { type: 'separator' },
        { role: 'hide', label: '隐藏 ' + appName },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        { role: 'quit', label: '退出 ' + appName },
      ],
    },
    { label: '文件', submenu: [{ role: 'close', label: '关闭窗口' }] },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '拷贝' },
        { role: 'paste', label: '粘贴' },
        { role: 'pasteAndMatchStyle', label: '粘贴并匹配样式' },
        { role: 'delete', label: '删除' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    { label: '显示', submenu: view },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        { type: 'separator' },
        { role: 'front', label: '前置全部窗口' },
      ],
    },
  ];
}

import {
  clipboard,
  Menu,
  type BrowserWindow,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
} from 'electron';
import { SafeExternalUrlSchema } from '@linetest/contracts';

/** 原生复制交给当前帧，保留选区和富文本。时间轴、文件等自有菜单已在渲染层消费右键。 */
export function editMenuItems(
  params: Pick<ContextMenuParams, 'isEditable' | 'editFlags' | 'linkURL' | 'mediaType'>,
  copyImage: () => void,
): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = [];
  const { canCut, canCopy, canPaste, canSelectAll } = params.editFlags;
  if (params.isEditable) items.push({ role: 'cut', label: '剪切', enabled: canCut });
  if (canCopy || params.isEditable) items.push({ role: 'copy', label: '复制', enabled: canCopy });
  if (params.isEditable) {
    items.push({ role: 'paste', label: '粘贴', enabled: canPaste });
    items.push({ role: 'selectAll', label: '全选', enabled: canSelectAll });
  }
  if (params.mediaType === 'image') items.push({ label: '复制图片', click: copyImage });
  const link = SafeExternalUrlSchema.safeParse(params.linkURL);
  if (link.success) items.push({ label: '复制链接', click: () => clipboard.writeText(link.data) });
  return items;
}

/** 仅安装到工作台窗口，不改变离屏渲染和录制窗口的行为。 */
export function registerEditMenu(window: BrowserWindow) {
  const contents = window.webContents;
  contents.on('context-menu', (_event, params) => {
    const items = editMenuItems(params, () => {
      if (!contents.isDestroyed()) contents.copyImageAt(params.x, params.y);
    });
    if (items.length)
      Menu.buildFromTemplate(items).popup({ window, ...(params.frame && { frame: params.frame }) });
  });
}

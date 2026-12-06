import type { WorkbenchSnapshot } from '@linetest/contracts';

export const ROUTES = {
  welcome: '/welcome',
  workbench: '/workbench',
  settings: '/settings',
  settingsTab: '/settings/:tab',
} as const;
/** 未匹配路径和设置返回按钮都以当前快照决定目的地。 */
export function defaultPath(view: WorkbenchSnapshot['view']) {
  return view.status === 'empty' ? ROUTES.welcome : ROUTES.workbench;
}

import type { DesktopBridgeApi } from '@linetest/contracts';
import './theme-tokens.css';
import styles from './Workbench.module.css';

declare global {
  interface Window {
    /** 沙箱预加载层提供的固定作品接口。 */
    linetest: DesktopBridgeApi;
  }
}
const workbench = document.getElementById('workbench');
if (workbench) {
  workbench.className = styles.workbench ?? '';
  window.linetest
    .getSnapshot()
    .then((snapshot) => {
      workbench.dataset.theme = snapshot.uiTheme;
      if (snapshot.view.status === 'empty') workbench.textContent = '尚未打开作品';
    })
    .catch(() => {
      workbench.textContent = '无法读取工作台状态';
    });
}

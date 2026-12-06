import type { UiTheme, WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../model/workbench-view';
/** 系统偏好由宿主持久化。快照仅返回生效主题，因此选择器单独展示当前外观。 */
export function ThemeSwitcher({
  theme,
  send,
}: {
  theme: WorkbenchSnapshot['uiTheme'];
  send: Send;
}) {
  return (
    <select
      aria-label="工作台外观"
      value=""
      onChange={(e) => {
        void send({ type: 'set_ui_theme', uiTheme: e.target.value as UiTheme });
      }}
    >
      <option value="" disabled>
        外观 · {theme === 'dark' ? '暗黑' : '明亮'}
      </option>
      <option value="dark">暗黑</option>
      <option value="light">明亮</option>
      <option value="system">跟随系统</option>
    </select>
  );
}

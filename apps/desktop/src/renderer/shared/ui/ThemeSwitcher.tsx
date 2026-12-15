import type { UiTheme, WorkbenchSnapshot } from '@linetest/contracts';
import { Sun03Icon, Moon02Icon, ComputerIcon } from '@hugeicons/core-free-icons';
import type { Send } from '../model/workbench-view';
import { SegmentedControl } from './controls/SegmentedControl';
import { Icon } from './primitives/Icon';
/** 快照仅提供生效外观；高亮实际明暗，始终允许重新选择系统偏好。 */
export function ThemeSwitcher({
  theme,
  send,
}: {
  theme: WorkbenchSnapshot['uiTheme'];
  send: Send;
}) {
  return (
    <SegmentedControl<UiTheme>
      label="工作台外观"
      value={theme}
      options={[
        {
          value: 'dark',
          label: (
            <>
              <Icon icon={Moon02Icon} size={13} />
              深色
            </>
          ),
        },
        {
          value: 'light',
          label: (
            <>
              <Icon icon={Sun03Icon} size={13} />
              浅色
            </>
          ),
        },
        {
          value: 'system',
          label: (
            <>
              <Icon icon={ComputerIcon} size={13} />
              跟随系统
            </>
          ),
        },
      ]}
      onChange={(uiTheme) => void send({ type: 'set_ui_theme', uiTheme })}
    />
  );
}

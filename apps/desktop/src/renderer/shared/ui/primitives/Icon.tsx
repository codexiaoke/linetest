import { HugeiconsIcon } from '@hugeicons/react';
import { Film01Icon } from '@hugeicons/core-free-icons';
/** 统一工具图标尺寸；按钮或相邻标题提供可访问名称。 */
export function Icon({ icon, size = 16 }: { icon: typeof Film01Icon; size?: number }) {
  return <HugeiconsIcon icon={icon} size={size} strokeWidth={1.7} aria-hidden="true" />;
}

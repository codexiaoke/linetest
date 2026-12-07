import { useId, useState } from 'react';
import type { AgentPermissionMode } from '@linetest/contracts';
import {
  ArrowDown01Icon,
  ArrowUp01Icon,
  Edit02Icon,
  LockIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
} from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../shared/ui';
import { usePopup } from '../../shared/ui/usePopup';
import popupStyles from '../../shared/ui/Popup.module.css';
import type { Send } from '../../shared/model';
import s from './AgentPermissionPicker.module.css';

interface PermissionOption {
  readonly mode: AgentPermissionMode;
  readonly shortLabel: string;
  readonly title: string;
  readonly description: string;
  readonly icon: typeof LockIcon;
}

/** 4 档智能体权限定义（对齐 T3 Code 分段交互）；任何档位均严守定稿锁与作品目录边界。 */
export const PERMISSION_OPTIONS: readonly PermissionOption[] = [
  {
    mode: 'approval_required',
    shortLabel: '逐项审批',
    title: '逐项审批',
    description: '每张修改卡与敏感权限都由你手动试看并同意后才生效。',
    icon: LockIcon,
  },
  {
    mode: 'auto_accept_edits',
    shortLabel: '自动接受',
    title: '自动接受编辑',
    description: '未锁定的视频修改卡（剪辑、画面、配音）自动生效且可撤销，命令权限仍需确认。',
    icon: Edit02Icon,
  },
  {
    mode: 'auto',
    shortLabel: '自动模式',
    title: '自动模式',
    description: '自动接受未锁定修改卡，并自动放行工作区内的常规操作权限。',
    icon: ShieldCheckIcon,
  },
  {
    mode: 'full_access',
    shortLabel: '完全访问',
    title: '完全访问',
    description: '允许执行命令与自动应用修改卡，无需逐项确认（仍守定稿锁与作品目录边界）。',
    icon: ShieldOffIcon,
  },
];

/** 输入栏底部的 4 档权限分段选择器，支持悬浮预览档位说明并即时持久化到本机配置。 */
export function AgentPermissionPicker({
  mode,
  send,
  disabled = false,
}: {
  mode: AgentPermissionMode;
  send: Send;
  disabled?: boolean;
}) {
  const { open, setOpen, trigger, panel } = usePopup();
  const [hovered, setHovered] = useState<AgentPermissionMode | null>(null);
  const popupId = useId();

  const fallbackOption: PermissionOption = {
    mode: 'approval_required',
    shortLabel: '逐项审批',
    title: '逐项审批',
    description: '每张修改卡与敏感权限都由你手动试看并同意后才生效。',
    icon: LockIcon,
  };
  const current = PERMISSION_OPTIONS.find((o) => o.mode === mode) ?? fallbackOption;
  const preview =
    (hovered ? PERMISSION_OPTIONS.find((o) => o.mode === hovered) : undefined) ?? current;
  const elevated = mode === 'auto' || mode === 'full_access';

  return (
    <>
      <Button
        ref={trigger}
        size="xs"
        variant="ghost"
        className={s.trigger}
        disabled={disabled}
        aria-label={`智能体权限：${current.title}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popupId : undefined}
        data-mode={mode}
        data-elevated={elevated || undefined}
        title={`权限模式：${current.title} — ${current.description}`}
        onClick={() => {
          setHovered(null);
          setOpen((v) => !v);
        }}
      >
        <Icon icon={current.icon} size={13} />
        <span className={s.triggerLabel}>{current.shortLabel}</span>
        <span className={s.chevron} aria-hidden="true">
          <Icon icon={open ? ArrowUp01Icon : ArrowDown01Icon} size={11} />
        </span>
      </Button>

      {open && (
        <div
          id={popupId}
          ref={panel}
          popover="manual"
          role="dialog"
          aria-label="智能体权限模式"
          className={[popupStyles.popup, s.popover].join(' ')}
        >
          <p className={s.heading}>权限</p>
          <div
            className={s.segmentBar}
            role="radiogroup"
            aria-label="权限档位"
            onMouseLeave={() => setHovered(null)}
          >
            {PERMISSION_OPTIONS.map((opt) => {
              const active = opt.mode === mode;
              return (
                <Button
                  key={opt.mode}
                  variant="ghost"
                  role="radio"
                  aria-checked={active}
                  aria-label={opt.title}
                  title={opt.title}
                  data-mode={opt.mode}
                  className={s.segmentBtn}
                  onMouseEnter={() => setHovered(opt.mode)}
                  onFocus={() => setHovered(opt.mode)}
                  onClick={() => {
                    if (opt.mode !== mode) {
                      void send({ type: 'set_agent_permission_mode', mode: opt.mode });
                    }
                    setOpen(false);
                  }}
                >
                  <Icon icon={opt.icon} size={15} />
                </Button>
              );
            })}
          </div>
          <div className={s.meta}>
            <span className={s.metaTitle}>{preview.title}</span>
            <p className={s.metaDesc}>{preview.description}</p>
          </div>
        </div>
      )}
    </>
  );
}

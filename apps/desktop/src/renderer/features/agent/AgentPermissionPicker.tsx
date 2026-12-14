import { useId, useState } from 'react';
import type { AgentPermissionMode } from '@linetest/contracts';
import {
  ArrowDown01Icon,
  ArrowUp01Icon,
  ShieldCheckIcon,
  ShieldOffIcon,
} from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../shared/ui';
import { usePopup } from '../../shared/ui/usePopup';
import popupStyles from '../../shared/ui/Popup.module.css';
import type { Send } from '../../shared/model';
import s from './AgentPermissionPicker.module.css';

interface PermissionOption {
  readonly mode: 'auto' | 'full_access';
  readonly shortLabel: string;
  readonly title: string;
  readonly description: string;
  readonly icon: typeof ShieldCheckIcon;
}

/** 面向创作者的 2 档智能体权限：默认自动模式，高权限可切完全访问；均严守定稿锁与作品目录边界。 */
export const PERMISSION_OPTIONS: readonly PermissionOption[] = [
  {
    mode: 'auto',
    shortLabel: '自动模式',
    title: '自动模式',
    description: '自动应用未锁定的视频修改并放行常规工具；涉及定稿锁、选素材或敏感命令时请你确认。',
    icon: ShieldCheckIcon,
  },
  {
    mode: 'full_access',
    shortLabel: '完全访问',
    title: '完全访问',
    description: '允许执行命令与自动应用修改，无需逐项确认（仍守定稿锁与作品目录边界）。',
    icon: ShieldOffIcon,
  },
];

/** 将历史配置档位归一化到界面公开的 2 档（仅保留自动模式与完全访问）。 */
export function visiblePermissionMode(mode: AgentPermissionMode): 'auto' | 'full_access' {
  return mode === 'full_access' ? 'full_access' : 'auto';
}

/** 输入栏底部的 2 档权限分段选择器，支持悬浮预览档位说明并即时持久化到本机配置。 */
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
  const [hovered, setHovered] = useState<'auto' | 'full_access' | null>(null);
  const popupId = useId();

  const normalized = visiblePermissionMode(mode);
  const current =
    PERMISSION_OPTIONS.find((o) => o.mode === normalized) ??
    (PERMISSION_OPTIONS[0] as PermissionOption);
  const preview =
    (hovered ? PERMISSION_OPTIONS.find((o) => o.mode === hovered) : undefined) ?? current;
  const elevated = normalized === 'full_access';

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
        data-mode={normalized}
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
              const active = opt.mode === normalized;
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
                  <Icon icon={opt.icon} size={14} />
                  <span>{opt.shortLabel}</span>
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

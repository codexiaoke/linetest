import { useId, useState } from 'react';
import type { AgentPermissionMode } from '@linetest/contracts';
import { ShieldCheckIcon, ShieldOffIcon } from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../../shared/ui';
import { usePopup } from '../../../shared/ui/usePopup';
import popupStyles from '../../../shared/ui/Popup.module.css';
import type { Send } from '../../../shared/model';
import s from './AgentPermissionPicker.module.css';

interface PermissionOption {
  readonly mode: 'auto' | 'full_access';
  readonly shortLabel: string;
  readonly title: string;
  readonly description: string;
  readonly icon: typeof ShieldCheckIcon;
}

/** 面向创作者的 2 档智能体权限：两档均保留定稿锁，外接命令授权与档位无关。 */
export const PERMISSION_OPTIONS: readonly PermissionOption[] = [
  {
    mode: 'auto',
    shortLabel: '自动模式',
    title: '自动模式',
    description: '导演的修改直接生效，定稿的片段不会被改。导演运行命令不再逐条问你。',
    icon: ShieldCheckIcon,
  },
  {
    mode: 'full_access',
    shortLabel: '完全访问',
    title: '完全访问',
    description: '和自动模式一样，另外内置导演遇到一般问题会自己拿主意。新片开工前仍会先请你确认。',
    icon: ShieldOffIcon,
  },
];

// 逐项确认只说明当前状态，不作为第三个可选项。
export const APPROVAL_STATUS = {
  title: '逐项确认',
  description: '导演的每处修改都要你确认后才生效。',
  icon: ShieldCheckIcon,
};

/** 旧版自动接受与自动模式等效，逐项确认则不能选中任一公开档位。 */
export function visiblePermissionMode(mode: AgentPermissionMode) {
  return mode === 'auto_accept_edits' ? 'auto' : mode;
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
  const current = PERMISSION_OPTIONS.find((o) => o.mode === normalized) ?? APPROVAL_STATUS;
  const preview =
    (hovered ? PERMISSION_OPTIONS.find((o) => o.mode === hovered) : undefined) ?? current;
  const elevated = normalized === 'full_access';

  return (
    <>
      <Button
        ref={trigger}
        iconOnly={normalized !== 'approval_required'}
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
        {normalized === 'approval_required' ? (
          current.title
        ) : (
          <Icon icon={current.icon} size={15} />
        )}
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
          <p className={s.heading}>
            {normalized === 'approval_required' ? '当前权限 · 逐项确认' : '权限'}
          </p>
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

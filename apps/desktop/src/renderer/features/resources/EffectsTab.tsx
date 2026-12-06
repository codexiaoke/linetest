import { command } from '../../shared/model';
import { Button } from '../../shared/ui';
import { addEffect, VISUAL_EFFECT_NAMES } from './clip-factory';
import { EffectPreviewIcon } from './PrimitivePreviewIcon';
import type { ResourcePanelProps } from './ResourcePanel';
import s from './ComponentsTab.module.css';

type VisualEffectKind = keyof typeof VISUAL_EFFECT_NAMES;

const EFFECT_GROUPS: readonly { title: string; kinds: readonly VisualEffectKind[] }[] = [
  { title: '镜头运镜', kinds: ['zoom', 'focus'] },
  { title: '演示增强', kinds: ['cursor', 'annotation'] },
  { title: '隐私保护', kinds: ['privacy'] },
];

/** 视觉特效面板按运镜、演示与隐私分组呈现，所有特效均为非破坏性叠加。 */
export function EffectsTab({ view, clip, send }: ResourcePanelProps) {
  const editable = view.status === 'base' && Boolean(clip) && !clip?.locks.locked;
  const tip = editable ? undefined : clip?.locks.locked ? '当前片段已锁定' : '请先在时间轴选中片段';
  return (
    <>
      {EFFECT_GROUPS.map((group) => (
        <div key={group.title} className={s.section}>
          <h3>{group.title}</h3>
          <div className={s.library}>
            {group.kinds.map((kind) => (
              <Button
                key={kind}
                className={s.primitive}
                data-kind={kind}
                disabled={!editable}
                title={tip}
                onClick={() =>
                  clip && void send(command(addEffect(kind, clip, crypto.randomUUID())))
                }
              >
                <span className={s.sample}>
                  <EffectPreviewIcon kind={kind} />
                </span>
                <span className={s.label}>{VISUAL_EFFECT_NAMES[kind]}</span>
              </Button>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}

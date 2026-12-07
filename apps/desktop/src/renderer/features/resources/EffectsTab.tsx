import { clearActiveTimelineDrag, command, writeTimelineDrag } from '../../shared/model';
import { Button } from '../../shared/ui';
import { addEffect, VISUAL_EFFECT_NAMES } from './clip-factory';
import { EffectPreviewIcon } from './PrimitivePreviewIcon';
import type { ResourcePanelProps } from './ResourcePanel';
import s from './ComponentsTab.module.css';

type VisualEffectKind = keyof typeof VISUAL_EFFECT_NAMES;

const EFFECT_GROUPS: readonly { title: string; kinds: readonly VisualEffectKind[] }[] = [
  { title: '镜头运镜', kinds: ['zoom', 'focus'] },
  { title: '标注高亮', kinds: ['annotation', 'highlighter', 'brace', 'stamp'] },
  { title: '演示与隐私', kinds: ['cursor', 'privacy'] },
];

/** 视觉特效面板按运镜、演示与隐私分组呈现，支持点击选中片段或直接拖放到时间轴片段上。 */
export function EffectsTab({ view, clip, send }: ResourcePanelProps) {
  const base = view.status === 'base';
  const editable = base && Boolean(clip) && !clip?.locks.locked;
  const tip = editable
    ? '点击或拖到时间轴片段上叠加'
    : clip?.locks.locked
      ? '当前片段已锁定'
      : '请先选中片段，或直接拖到时间轴片段上';
  return (
    <>
      {EFFECT_GROUPS.map((group) => (
        <div key={group.title} className={s.section}>
          <h3>{group.title}</h3>
          <div className={s.library}>
            {group.kinds.map((kind) => (
              <div
                key={kind}
                className={s.dragHost}
                draggable={base}
                title={tip}
                onDragStart={(e) => {
                  if (!base) return;
                  writeTimelineDrag(e.dataTransfer, { kind: 'effect', effectKind: kind });
                }}
                onDragEnd={() => clearActiveTimelineDrag()}
              >
                <Button
                  className={s.primitive}
                  data-kind={kind}
                  disabled={!editable}
                  onClick={() =>
                    clip && void send(command(addEffect(kind, clip, crypto.randomUUID())))
                  }
                >
                  <span className={s.sample}>
                    <EffectPreviewIcon kind={kind} />
                  </span>
                  <span className={s.label}>{VISUAL_EFFECT_NAMES[kind]}</span>
                </Button>
              </div>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}

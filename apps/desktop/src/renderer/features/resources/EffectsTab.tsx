import { COLOR_GRADE_PRESETS, type WorkCommand } from '@linetest/contracts';
import {
  clearActiveTimelineDrag,
  command,
  commands,
  writeTimelineDrag,
  type ClipView,
} from '../../shared/model';
import { Button } from '../../shared/ui';
import { addEffect, VISUAL_EFFECT_NAMES } from './clip-factory';
import { EffectPreviewIcon } from './PrimitivePreviewIcon';
import type { ResourcePanelProps } from './ResourcePanel';
import s from './ComponentsTab.module.css';

type VisualEffectKind = keyof typeof VISUAL_EFFECT_NAMES;

const GRADE_GROUP = {
  title: '电影调色',
  kinds: COLOR_GRADE_PRESETS.map(({ id }) => `grade_${id}` as const),
};
const EFFECT_GROUPS: readonly { title: string; kinds: readonly VisualEffectKind[] }[] = [
  { title: '镜头运镜', kinds: ['zoom', 'focus'] },
  GRADE_GROUP,
  { title: '标注高亮', kinds: ['annotation', 'highlighter', 'brace', 'stamp'] },
  { title: '演示与隐私', kinds: ['cursor', 'privacy'] },
];

function grades(clip: ClipView) {
  return clip.effects.filter((effect) => effect.kind === 'color_grade');
}

/** 删除旧调色会触及特效自身及其目标元素的定稿锁。批量同步时整个跳过这些片段。 */
function canReplaceGrade(clip: ClipView) {
  return (
    !clip.locks.locked &&
    grades(clip).every(
      ({ id, targetElementId }) =>
        !clip.locks.elementIds.includes(id) &&
        !(targetElementId && clip.locks.elementIds.includes(targetElementId)),
    )
  );
}

function removeGrades(clip: ClipView): WorkCommand[] {
  return grades(clip).map(({ id }) => ({ type: 'remove_effect', clipId: clip.id, effectId: id }));
}

/** 特效卡支持点击或拖放；切换与跨主画同步在宿主中各形成一次可撤销的编辑。 */
export function EffectsTab({ view, clip, send }: ResourcePanelProps) {
  const base = view.status === 'base';
  const editable = base && Boolean(clip) && !clip?.locks.locked;
  const gradeEditable = base && !!clip && canReplaceGrade(clip);
  // 拖入可产生多个调色，按叠加顺序取最后一套作为同步样本。
  const source = clip && grades(clip).at(-1);
  const targets =
    base && source
      ? view.work.tracks
          .filter((track) => track.kind === 'main')
          .flatMap((track) =>
            track.clips.filter((target) => target.id !== clip?.id && canReplaceGrade(target)),
          )
      : [];
  function applyPreset(kind: VisualEffectKind) {
    if (!clip || !editable) return;
    const add = addEffect(kind, clip, crypto.randomUUID());
    if (add.effect.kind === 'color_grade' && source) {
      void send(commands([...removeGrades(clip), add]));
    } else {
      void send(command(add));
    }
  }
  function syncGrade() {
    if (!source || !targets.length) return;
    // 只复制色彩设置；各目标使用自己的片段时长、独立特效 ID，不继承源镜头的挂靠。
    const { intensity, exposure, contrast, saturation, temperature, vignette } = source;
    const settings = { intensity, exposure, contrast, saturation, temperature, vignette };
    const batch = targets.flatMap((target): WorkCommand[] => {
      const add = addEffect(`grade_${source.preset}`, target, crypto.randomUUID());
      return [...removeGrades(target), { ...add, effect: { ...add.effect, ...settings } }];
    });
    void send(commands(batch));
  }
  const tip = editable
    ? '点击应用到当前片段，或拖到时间轴片段上'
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
                  disabled={group === GRADE_GROUP ? !gradeEditable : !editable}
                  onClick={() => applyPreset(kind)}
                >
                  <span className={s.sample}>
                    <EffectPreviewIcon kind={kind} />
                  </span>
                  <span className={s.label}>{VISUAL_EFFECT_NAMES[kind]}</span>
                </Button>
              </div>
            ))}
          </div>
          {group === GRADE_GROUP && (
            <Button disabled={!targets.length} onClick={syncGrade}>
              同步到全部主画
            </Button>
          )}
        </div>
      ))}
    </>
  );
}

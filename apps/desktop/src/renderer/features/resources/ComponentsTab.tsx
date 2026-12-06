import { TICKS_PER_SECOND } from '@linetest/contracts';
import { Button } from '../../shared/ui';
import {
  buildElementClip,
  clearActiveTimelineDrag,
  insertClipNonOverlapping,
  writeTimelineDrag,
} from '../../shared/model';
import { CLIP_NAMES, insertionTrack, type ClipKind } from './clip-factory';
import { PrimitivePreviewIcon } from './PrimitivePreviewIcon';
import type { ResourcePanelProps } from './ResourcePanel';
import s from './ComponentsTab.module.css';

const ELEMENT_GROUPS: readonly { title: string; kinds: readonly ClipKind[] }[] = [
  { title: '代码与终端', kinds: ['code_stepper', 'terminal_box'] },
  { title: '图解与结构', kinds: ['diagram_graph', 'queue_track', 'matrix_grid'] },
  { title: '标注与文字', kinds: ['callout_card', 'math_formula', 'narration'] },
];

const DEFAULT_ELEMENT_DURATION = 4 * TICKS_PER_SECOND;

/** 元素库仅放置画面讲解原语与字幕卡片；支持点击自动防重叠落轨，也支持直接拖入时间轴。 */
export function ComponentsTab({ view, tick, send }: ResourcePanelProps) {
  const editable = view.status === 'base';
  return (
    <>
      {ELEMENT_GROUPS.map((group) => (
        <div key={group.title} className={s.section}>
          <h3>{group.title}</h3>
          <div className={s.library}>
            {group.kinds.map((kind) => {
              const track = insertionTrack(kind, view.work.tracks);
              const tip =
                kind === 'narration'
                  ? track
                    ? '点击或拖入时间轴添加纯文字字幕（可按需配音）'
                    : '缺少适用轨道'
                  : track
                    ? '点击或拖入时间轴添加到' + track.title
                    : '缺少适用轨道';
              return (
                <Button
                  key={kind}
                  className={s.primitive}
                  data-kind={kind}
                  draggable={editable && Boolean(track)}
                  disabled={!editable || !track}
                  title={tip}
                  onDragStart={(e) => {
                    if (!editable || !track) return;
                    writeTimelineDrag(e.dataTransfer, {
                      kind: 'primitive',
                      clipKind: kind,
                      preferredTrackKind: track.kind,
                      durationTicks: DEFAULT_ELEMENT_DURATION,
                    });
                  }}
                  onDragEnd={() => clearActiveTimelineDrag()}
                  onClick={() =>
                    track &&
                    void insertClipNonOverlapping(
                      view,
                      send,
                      track.kind,
                      tick,
                      DEFAULT_ELEMENT_DURATION,
                      (resolvedStart) => buildElementClip(kind, resolvedStart, crypto.randomUUID()),
                      track.id,
                    )
                  }
                >
                  <span className={s.sample}>
                    <PrimitivePreviewIcon kind={kind} />
                  </span>
                  <span className={s.label}>{CLIP_NAMES[kind]}</span>
                </Button>
              );
            })}
          </div>
        </div>
      ))}
    </>
  );
}

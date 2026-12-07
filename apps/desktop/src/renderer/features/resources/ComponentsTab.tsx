import { SCENE_TEMPLATE_CATALOG, TICKS_PER_SECOND } from '@linetest/contracts';
import { Button } from '../../shared/ui';
import {
  buildElementClip,
  clearActiveTimelineDrag,
  insertClipNonOverlapping,
  writeTimelineDrag,
  planClipInsertion,
} from '../../shared/model';
import { CLIP_NAMES, insertionTrack, type ClipKind } from './clip-factory';
import { PrimitivePreviewIcon, SceneTemplatePreviewIcon } from './PrimitivePreviewIcon';
import type { ResourcePanelProps } from './ResourcePanel';
import s from './ComponentsTab.module.css';

const ELEMENT_GROUPS: readonly { title: string; kinds: readonly ClipKind[] }[] = [
  { title: '数据与对比', kinds: ['data_chart', 'compare_table', 'metric_hud'] },
  { title: '贴纸与叙事', kinds: ['mascot_badge', 'kanban_board'] },
  { title: '媒体与引用', kinds: ['quote_card', 'pip_frame', 'callout_card', 'narration'] },
  {
    title: '代码与原理',
    kinds: [
      'code_stepper',
      'terminal_box',
      'diagram_graph',
      'queue_track',
      'matrix_grid',
      'math_formula',
    ],
  },
];

const DEFAULT_ELEMENT_DURATION = 4 * TICKS_PER_SECOND;

/** 原语与字幕可点击或拖入时间轴，舞台模板由宿主按主画轨空位插入。 */
export function ComponentsTab({ view, tick, send }: ResourcePanelProps) {
  const editable = view.status === 'base';
  const main = view.work.tracks.find((track) => track.kind === 'main');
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
      <div className={s.section}>
        <h3>3D 与动效舞台</h3>
        <div className={s.library}>
          {SCENE_TEMPLATE_CATALOG.map((template) => (
            <Button
              key={template.id}
              data-kind={template.id}
              className={s.primitive}
              disabled={!editable || !main}
              title={template.description}
              onClick={() => {
                if (!editable || !main) return;
                const { trackId, startTick } = planClipInsertion(
                  view,
                  'main',
                  tick,
                  template.durationTicks,
                  main.id,
                );
                void send({
                  type: 'insert_scene_template',
                  templateId: template.id,
                  startTick,
                  trackId,
                });
              }}
            >
              <span className={s.sample}>
                <SceneTemplatePreviewIcon kind={template.id} />
              </span>
              <span className={s.label}>
                {template.label}
                <small className={s.runtime}>
                  {template.runtime === 'three' ? 'Three.js' : 'Canvas 2D'}
                </small>
              </span>
            </Button>
          ))}
        </div>
      </div>
    </>
  );
}

import {
  SCENE_TEMPLATE_CATALOG,
  TICKS_PER_SECOND,
  type SceneTemplateCategory,
} from '@linetest/contracts';
import {
  DashboardSpeed02Icon,
  FunctionIcon,
  MountainIcon,
  Orbit01Icon,
} from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../shared/ui';
import {
  buildElementClip,
  clearActiveTimelineDrag,
  insertClipNonOverlapping,
  writeTimelineDrag,
  planClipInsertion,
} from '../../shared/model';
import { buildCosmicWidgetClip, CLIP_NAMES, insertionTrack, type ClipKind } from './clip-factory';
import { PrimitivePreviewIcon, SceneTemplatePreviewIcon } from './PrimitivePreviewIcon';
import type { ResourcePanelProps } from './ResourcePanel';
import { OnlineMediaPanel } from './OnlineMediaPanel';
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
const COSMIC_WIDGETS = [
  { id: 'wire_sphere', label: '线框球体', icon: Orbit01Icon },
  { id: 'dial_gauge', label: '刻度仪表', icon: DashboardSpeed02Icon },
  { id: 'terrain_peak', label: '地形山峰', icon: MountainIcon },
  { id: 'formula_card', label: '科幻公式卡', icon: FunctionIcon },
] as const;

const TEMPLATE_SECTIONS: readonly {
  readonly category: SceneTemplateCategory;
  readonly title: string;
}[] = [
  { category: 'principle', title: '原理模板' },
  { category: 'stage', title: '3D 与动效舞台' },
  { category: 'overlay', title: '实拍透明包装' },
];

/** 原语与字幕可点击或拖入时间轴，模板按类别在主画轨或叠加轨寻找空位。 */
export function ComponentsTab({ view, tick, send, plugins }: ResourcePanelProps) {
  const editable = view.status === 'base';
  const main = view.work.tracks.find((track) => track.kind === 'main');
  const overlay = view.work.tracks.find((track) => track.kind === 'overlay');
  return (
    <>
      {editable && <OnlineMediaPanel plugins={plugins} send={send} />}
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
      {TEMPLATE_SECTIONS.map((section) => {
        const track = section.category === 'overlay' ? overlay : main;
        const templates = SCENE_TEMPLATE_CATALOG.filter(
          (template) => template.category === section.category,
        );
        if (templates.length === 0) return null;
        return (
          <div key={section.category} className={s.section}>
            <h3>{section.title}</h3>
            <div className={s.library}>
              {templates.map((template) => (
                <Button
                  key={template.id}
                  data-kind={template.id}
                  className={s.primitive}
                  disabled={!editable || !track}
                  title={template.description}
                  onClick={() => {
                    if (!editable || !track) return;
                    const plan = planClipInsertion(
                      view,
                      track.kind,
                      tick,
                      template.durationTicks,
                      track.id,
                    );
                    void send({
                      type: 'insert_scene_template',
                      templateId: template.id,
                      // 模板命令只接收已有轨道。全满时由宿主在首轨顺延，插入仍可一步撤销。
                      startTick: plan.createTrack ? tick : plan.startTick,
                      trackId: plan.createTrack ? track.id : plan.trackId,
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
        );
      })}
      <div className={s.section}>
        <h3>科幻原语</h3>
        <div className={s.library}>
          {COSMIC_WIDGETS.map((widget) => (
            <Button
              key={widget.id}
              data-kind={widget.id}
              className={s.primitive}
              disabled={!editable || !main}
              onClick={() => {
                if (!editable || !main) return;
                void insertClipNonOverlapping(
                  view,
                  send,
                  'main',
                  tick,
                  DEFAULT_ELEMENT_DURATION,
                  (startTick) => buildCosmicWidgetClip(widget, startTick, DEFAULT_ELEMENT_DURATION),
                  main.id,
                );
              }}
            >
              <span className={s.sample}>
                <Icon icon={widget.icon} size={23} />
              </span>
              <span className={s.label}>{widget.label}</span>
            </Button>
          ))}
        </div>
      </div>
    </>
  );
}

import { Button } from '../../shared/ui';
import { command } from '../../shared/model';
import { addClip, CLIP_NAMES, insertionTrack, type ClipKind } from './clip-factory';
import { PrimitivePreviewIcon } from './PrimitivePreviewIcon';
import type { ResourcePanelProps } from './ResourcePanel';
import s from './ComponentsTab.module.css';

const ELEMENT_GROUPS: readonly { title: string; kinds: readonly ClipKind[] }[] = [
  { title: '代码与终端', kinds: ['code_stepper', 'terminal_box'] },
  { title: '图解与结构', kinds: ['diagram_graph', 'queue_track', 'matrix_grid'] },
  { title: '标注与文字', kinds: ['callout_card', 'math_formula', 'narration'] },
];

/** 元素库仅放置画面讲解原语与字幕卡片；点击在播放头按类别自动落轨。 */
export function ComponentsTab({ view, tick, send }: ResourcePanelProps) {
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
                    ? '插入纯文字字幕到' + track.title + '（可按需生成配音）'
                    : '缺少适用轨道'
                  : track
                    ? '插入到' + track.title
                    : '缺少适用轨道';
              return (
                <Button
                  key={kind}
                  className={s.primitive}
                  data-kind={kind}
                  disabled={view.status !== 'base' || !track}
                  title={tip}
                  onClick={() =>
                    track && void send(command(addClip(kind, track.id, tick, crypto.randomUUID())))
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

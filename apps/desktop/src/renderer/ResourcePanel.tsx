import { useState } from 'react';
import { Layers01Icon } from '@hugeicons/core-free-icons';
import type { LicenseStatus, TransitionSpec } from '@linetest/contracts';
import { addClip, addEffect, CLIP_NAMES, EFFECT_NAMES, type ClipKind } from './clip-library';
import {
  command,
  timecode,
  TRANSITIONS,
  type ClipView,
  type Send,
  type WorkView,
} from './workbench-model';
import { Icon } from './Controls';
import s from './Workbench.module.css';

interface Props {
  view: WorkView;
  clip: ClipView | undefined;
  send: Send;
  tick: number;
  select: (id: string, frame: number) => void;
}
function Outline({ view, clip, select }: Props) {
  return (
    <>
      {view.timeline.unresolved.length > 0 && (
        <div className={s.warning}>
          <strong>语义锚点失联</strong>
          {view.timeline.unresolved.map((u) => (
            <p key={u.clipId}>
              {u.clipId} → {u.targetClipId} / {u.cueId}
            </p>
          ))}
        </div>
      )}
      {view.work.tracks.map((track) => (
        <section className={s.trackOutline} key={track.id}>
          <h3>
            {track.title}
            <small>{track.clips.length}</small>
          </h3>
          {track.clips.map((c) => {
            const t = view.timeline.clips.find((i) => i.clipId === c.id);
            return (
              <button
                key={c.id}
                aria-pressed={clip?.id === c.id}
                onClick={() => select(c.id, t?.startFrame ?? 0)}
              >
                <strong>
                  {c.locks.locked || c.locks.elementIds.length ? '🔒 ' : ''}
                  {c.title || c.id}
                </strong>
                {t && (
                  <small>
                    {timecode(t.range.startTick)} – {timecode(t.range.endTick)}
                    <br />帧 [{t.startFrame}, {t.endFrame})
                  </small>
                )}
              </button>
            );
          })}
        </section>
      ))}
    </>
  );
}
function Library({ view, clip, send, tick }: Props) {
  const visual = view.work.tracks.filter((t) => t.kind === 'main' || t.kind === 'overlay');
  const [trackId, setTrackId] = useState(visual[0]?.id ?? '');
  const chosen = visual.find((t) => t.id === trackId) ?? visual[0],
    voice = view.work.tracks.find((t) => t.kind === 'voice');
  const timing = view.timeline.clips.find((c) => c.clipId === clip?.id);
  const sorted = view.timeline.clips
    .filter((c) => c.trackId === timing?.trackId)
    .sort((a, b) => a.range.startTick - b.range.startTick);
  const next = timing ? sorted[sorted.indexOf(timing) + 1] : undefined;
  const adjacent =
    timing && next && next.range.startTick <= timing.range.endTick ? next : undefined;
  function insert(kind: ClipKind) {
    const track = kind === 'narration' ? voice : chosen;
    if (!track) return;
    const end = view.timeline.clips
      .filter((c) => c.trackId === track.id)
      .reduce((v, c) => Math.max(v, c.range.endTick), 0);
    const at = track.kind === 'overlay' ? tick : end;
    void send(command(addClip(kind, track.id, at, crypto.randomUUID())));
  }
  function transition(kind: TransitionSpec['kind']) {
    if (!clip || !adjacent || !timing) return;
    void send(
      command({
        type: 'add_transition',
        transition: {
          id: crypto.randomUUID(),
          kind,
          fromClipId: clip.id,
          toClipId: adjacent.clipId,
          durationTicks:
            kind === 'cut'
              ? 0
              : Math.min(
                  30000,
                  timing.range.endTick - timing.range.startTick,
                  adjacent.range.endTick - adjacent.range.startTick,
                ),
        },
      }),
    );
  }
  return (
    <fieldset disabled={view.status === 'preview'}>
      <h3>添加片段</h3>
      <label className={s.row}>
        画面轨道
        <select value={chosen?.id ?? ''} onChange={(e) => setTrackId(e.target.value)}>
          {visual.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </select>
      </label>
      <div className={s.libraryGrid}>
        {(Object.keys(CLIP_NAMES) as ClipKind[]).map((k) => (
          <button key={k} disabled={k === 'narration' ? !voice : !chosen} onClick={() => insert(k)}>
            <span>+</span>
            {CLIP_NAMES[k]}
          </button>
        ))}
      </div>
      <h3>片段特效</h3>
      <div className={s.libraryGrid}>
        {(Object.keys(EFFECT_NAMES) as (keyof typeof EFFECT_NAMES)[]).map((k) => (
          <button
            key={k}
            disabled={!clip || clip.locks.locked}
            onClick={() => clip && void send(command(addEffect(k, clip, crypto.randomUUID())))}
          >
            {EFFECT_NAMES[k]}
          </button>
        ))}
      </div>
      <h3>转至下一片段</h3>
      {clip && !adjacent && <small>需要同轨相接或重叠的下一片段</small>}
      <div className={s.libraryGrid}>
        {(Object.keys(TRANSITIONS) as TransitionSpec['kind'][]).map((k) => (
          <button key={k} disabled={!adjacent || clip?.locks.locked} onClick={() => transition(k)}>
            {TRANSITIONS[k]}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
function Assets({ view, clip, send, tick }: Props) {
  const licenses: Record<LicenseStatus, string> = {
    unconfirmed: '待确认',
    owned: '自有',
    licensed: '已授权',
    restricted: '受限',
  };
  return (
    <fieldset disabled={view.status === 'preview'}>
      <h3>素材 · {view.work.assets.length}</h3>
      {!view.work.assets.length && <p>尚无登记素材</p>}
      {view.work.assets.map((a) => (
        <article className={s.card} key={a.id}>
          <p>{a.location.path}</p>
          <label>
            授权状态
            <select
              value={a.licenseStatus}
              onChange={(e) =>
                void send(
                  command({
                    type: 'update_asset',
                    asset: { ...a, licenseStatus: e.target.value as LicenseStatus },
                  }),
                )
              }
            >
              {Object.entries(licenses).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </article>
      ))}
      <h3>创作者批注</h3>
      <form
        className={s.form}
        onSubmit={async (e) => {
          e.preventDefault();
          const f = e.currentTarget,
            text = String(new FormData(f).get('note')).trim();
          if (
            text &&
            (await send(
              command({
                type: 'add_annotation',
                annotation: {
                  id: crypto.randomUUID(),
                  atTick: tick,
                  text,
                  status: 'open',
                  ...(clip ? { clipId: clip.id } : {}),
                },
              }),
            ))
          )
            f.reset();
        }}
      >
        <textarea name="note" required aria-label="批注内容" placeholder="在当前播放头添加批注…" />
        <button>添加批注 · {timecode(tick)}</button>
      </form>
      {view.work.annotations.map((a) => (
        <article key={a.id} className={s.card}>
          <span className={s.mono}>{timecode(a.atTick)}</span>
          <p>{a.text}</p>
          <button
            onClick={() =>
              void send(
                command({
                  type: 'update_annotation',
                  annotation: { ...a, status: a.status === 'open' ? 'resolved' : 'open' },
                }),
              )
            }
          >
            {a.status === 'open' ? '标为已解决' : '重新打开'}
          </button>
        </article>
      ))}
    </fieldset>
  );
}
/** 依据宿主轨道和解析区间显示大纲、命令库、素材授权与创作者批注。 */
export function ResourcePanel(props: Props) {
  const [tab, setTab] = useState('大纲');
  return (
    <section className={s.resources} aria-label="资源与大纲">
      <header className={s.panelHead}>
        <h2>
          <Icon icon={Layers01Icon} />
          资源与大纲
        </h2>
      </header>
      <nav className={s.tabs} aria-label="资源类别">
        {['大纲', '原语与效果', '素材与批注'].map((t) => (
          <button key={t} aria-pressed={t === tab} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </nav>
      <div className={s.resourceBody}>
        {tab === '大纲' ? (
          <Outline {...props} />
        ) : tab === '原语与效果' ? (
          <Library {...props} />
        ) : (
          <Assets {...props} />
        )}
      </div>
    </section>
  );
}

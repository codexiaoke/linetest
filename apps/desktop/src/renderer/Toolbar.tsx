import { useEffect, useRef, useState } from 'react';
import {
  FolderOpenIcon,
  PlusSignIcon,
  Undo02Icon,
  Redo02Icon,
  ArrowUpRight01Icon,
} from '@hugeicons/core-free-icons';
import { FPS_PRESETS, type AspectRatio, type WorkbenchSnapshot } from '@linetest/contracts';
import { activeTake, command, viewport, type Send, type WorkView } from './workbench-model';
import { Brand, CreateForm, Dialog, Icon, ThemeSelect } from './Controls';
import s from './Workbench.module.css';

function Jobs({ snapshot, send }: { snapshot: WorkbenchSnapshot; send: Send }) {
  const names = {
    queued: '等待中',
    running: '进行中',
    completed: '已完成',
    failed: '失败',
    cancelled: '已取消',
  };
  return (
    <div className={s.list}>
      {!snapshot.jobs.length && <p>暂无后台任务</p>}
      {snapshot.jobs.map((job) => (
        <article key={job.id} className={s.card}>
          <strong>{job.title}</strong>
          <span className={s.badge}>{names[job.state.status]}</span>
          {job.state.status === 'running' && (
            <label>
              进度 {Math.round(job.state.progress * 100)}%
              <progress max={1} value={job.state.progress} />
            </label>
          )}
          {job.state.status === 'completed' && <p>{job.state.outputPath}</p>}
          {job.state.status === 'failed' && <p role="alert">{job.state.message}</p>}
          {['queued', 'running'].includes(job.state.status) && (
            <button onClick={() => void send({ type: 'cancel_job', jobId: job.id })}>
              取消任务
            </button>
          )}
        </article>
      ))}
    </div>
  );
}
function ExportForm({ view, send, done }: { view: WorkView; send: Send; done: () => void }) {
  const fps = [
    view.work.fps,
    ...FPS_PRESETS.filter(
      (f) => f.numerator !== view.work.fps.numerator || f.denominator !== view.work.fps.denominator,
    ),
  ];
  const v = viewport(view.work.aspectRatio);
  return (
    <form
      className={s.form}
      onSubmit={async (e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget),
          scale = Number(data.get('scale'));
        const rate = fps[Number(data.get('fps'))] ?? view.work.fps,
          outputPath = String(data.get('output')).trim();
        if (
          await send({
            type: 'start_export',
            preset: {
              aspectRatio: v.aspectRatio,
              widthPx: v.widthPx * scale,
              heightPx: v.heightPx * scale,
              fps: rate,
              format: 'mp4',
            },
            ...(outputPath ? { outputPath } : {}),
          })
        )
          done();
      }}
    >
      <label>
        分辨率
        <select name="scale">
          {[1, 2].map((k) => (
            <option key={k} value={k}>
              {v.widthPx * k} × {v.heightPx * k}
            </option>
          ))}
        </select>
      </label>
      <label>
        帧率
        <select name="fps">
          {fps.map((f, i) => (
            <option key={i} value={i}>
              {f.numerator}
              {f.denominator !== 1 ? '/' + f.denominator : ''} fps
            </option>
          ))}
        </select>
      </label>
      <label>
        输出路径（可选）
        <input name="output" placeholder="使用默认导出位置" />
      </label>
      <button className={s.primary}>开始导出</button>
    </form>
  );
}
/** 全局操作只提交宿主请求；历史与任务列表始终取自当前快照。 */
export function Toolbar({
  snapshot,
  view,
  send,
  prompter,
  togglePrompter,
}: {
  snapshot: WorkbenchSnapshot;
  view: WorkView;
  send: Send;
  prompter: boolean;
  togglePrompter: () => void;
}) {
  const [panel, setPanel] = useState<'create' | 'history' | 'jobs' | 'export' | null>(null);
  const base = view.status === 'base';
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        !(e.metaKey || e.ctrlKey) ||
        e.altKey ||
        e.key.toLowerCase() !== 'z' ||
        document.querySelector('dialog[open]')
      )
        return;
      if (
        e.target instanceof HTMLElement &&
        (e.target.isContentEditable || e.target.closest('input,textarea,select'))
      )
        return;
      if (base && (e.shiftKey ? snapshot.redoCount : snapshot.undoCount)) {
        e.preventDefault();
        void send({ type: e.shiftKey ? 'redo' : 'undo' });
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [send, base, snapshot.undoCount, snapshot.redoCount]);
  const close = () => setPanel(null);
  return (
    <header className={s.toolbar}>
      <div className={s.topline}>
        <Brand />
        <div className={s.project} title={view.workDirectory}>
          <strong>{view.work.metadata.title}</strong>
          <small>{view.workDirectory ?? '作品目录未提供'}</small>
        </div>
        <ThemeSelect theme={snapshot.uiTheme} send={send} />
      </div>
      <div className={s.tools}>
        <button title="打开已有作品目录" onClick={() => void send({ type: 'open_work' })}>
          <Icon icon={FolderOpenIcon} />
          打开
        </button>
        <button onClick={() => setPanel('create')}>
          <Icon icon={PlusSignIcon} />
          新建
        </button>
        <button
          title="撤销"
          aria-label="撤销"
          disabled={!base || !snapshot.undoCount}
          onClick={() => void send({ type: 'undo' })}
        >
          <Icon icon={Undo02Icon} />
        </button>
        <button
          title="重做"
          aria-label="重做"
          disabled={!base || !snapshot.redoCount}
          onClick={() => void send({ type: 'redo' })}
        >
          <Icon icon={Redo02Icon} />
        </button>
        <button onClick={() => setPanel('history')}>历史</button>
        <select
          aria-label="成片画幅"
          value={view.work.aspectRatio}
          disabled={!base}
          onChange={(e) =>
            void send(
              command({ type: 'set_aspect_ratio', aspectRatio: e.target.value as AspectRatio }),
            )
          }
        >
          <option value="16:9">16:9 横屏</option>
          <option value="9:16">9:16 竖屏</option>
        </select>
        <button aria-pressed={prompter} onClick={togglePrompter}>
          提词器
        </button>
        <button onClick={() => setPanel('jobs')}>任务 {snapshot.jobs.length}</button>
        <button className={s.primary} disabled={!base} onClick={() => setPanel('export')}>
          导出 MP4
          <Icon icon={ArrowUpRight01Icon} />
        </button>
      </div>
      {view.status === 'preview' && (
        <div className={s.previewBanner}>
          <strong>正在试看修改卡</strong>
          {(
            [
              ['end_preview', '退出试看'],
              ['accept', '接受修改'],
              ['reject', '拒绝修改'],
            ] as const
          ).map(([action, label]) => (
            <button
              key={action}
              onClick={() => void send({ type: 'review_card', action, cardId: view.cardId })}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {panel === 'create' && (
        <Dialog close={close} title="新建作品">
          <CreateForm send={send} done={close} />
        </Dialog>
      )}
      {panel === 'export' && (
        <Dialog close={close} title="导出 MP4">
          <ExportForm view={view} send={send} done={() => setPanel('jobs')} />
        </Dialog>
      )}
      {panel === 'jobs' && (
        <Dialog close={close} title="后台任务">
          <Jobs snapshot={snapshot} send={send} />
        </Dialog>
      )}
      {panel === 'history' && (
        <Dialog close={close} title="历史快照">
          <form
            className={s.row}
            onSubmit={async (e) => {
              e.preventDefault();
              const f = e.currentTarget;
              if (
                await send({
                  type: 'create_snapshot',
                  label: String(new FormData(f).get('label')).trim(),
                })
              )
                f.reset();
            }}
          >
            <input name="label" required aria-label="快照名称" placeholder="快照名称" />
            <button disabled={!base}>保存快照</button>
          </form>
          {!snapshot.snapshots.length && <p>暂无历史快照</p>}
          {snapshot.snapshots.map((item) => (
            <article key={item.id} className={s.card}>
              <strong>{item.label}</strong>
              <small>{new Date(item.createdAt).toLocaleString()}</small>
              <button
                disabled={!base}
                onClick={() => void send({ type: 'restore_snapshot', snapshotId: item.id })}
              >
                恢复快照
              </button>
            </article>
          ))}
        </Dialog>
      )}
    </header>
  );
}
/** 按实际人声轨的解析时间定位台词，播放跨句时自动滚动。 */
export function Prompter({
  view,
  tick,
  close,
}: {
  view: WorkView;
  tick: number;
  close: () => void;
}) {
  const lines = view.work.tracks
    .filter((t) => t.kind === 'voice')
    .flatMap((t) =>
      t.clips.flatMap((c) => {
        const p = activeTake(c)?.payload;
        const timing = view.timeline.clips.find((v) => v.clipId === c.id);
        return p?.kind === 'narration' && timing
          ? [{ id: c.id, text: p.text, range: timing.range }]
          : [];
      }),
    )
    .sort((a, b) => a.range.startTick - b.range.startTick);
  const current = lines.find((l) => l.range.startTick <= tick && tick < l.range.endTick)?.id;
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest' });
  }, [current]);
  return (
    <aside className={s.prompter}>
      <header>
        <h3>旁白提词器</h3>
        <button onClick={close} aria-label="关闭提词器">
          ×
        </button>
      </header>
      <div>
        {!lines.length && <p>人声轨暂无旁白</p>}
        {lines.map((l) => (
          <p ref={l.id === current ? ref : undefined} data-current={l.id === current} key={l.id}>
            {l.text}
          </p>
        ))}
      </div>
      <small>原生单窗口录制（ScreenCaptureKit）将在第 2 阶段接通</small>
    </aside>
  );
}

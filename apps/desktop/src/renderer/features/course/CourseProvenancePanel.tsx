import { useState } from 'react';
import type { CourseSnapshot } from '@linetest/contracts';
import { sourceText, timecode, type Send } from '../../shared/model';
import { Badge, Button, Dialog } from '../../shared/ui';
import s from './CourseWorkspace.module.css';

const SOURCE_LABELS = { code: '代码', data: '数据', screenshot: '截图', asset: '素材' };
const SCAN_TIME = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

/** 扫描结果来自宿主快照；命中位置使用目标课节的绝对 Tick。 */
export function CourseProvenancePanel({
  course,
  send,
  close,
}: {
  course: CourseSnapshot;
  send: Send;
  close: () => void;
}) {
  const [pending, setPending] = useState<'scan' | 'jump' | null>(null);
  const { lastScannedAt, staleHits } = course;
  const hitsByEpisode = new Map<string, (typeof staleHits)[number][]>();
  for (const hit of staleHits) {
    const hits = hitsByEpisode.get(hit.episodeId);
    if (hits) hits.push(hit);
    else hitsByEpisode.set(hit.episodeId, [hit]);
  }
  const missingCount = course.episodes.filter(({ exists }) => !exists).length;

  async function scan() {
    if (pending) return;
    setPending('scan');
    try {
      await send({ type: 'scan_course_provenance' });
    } finally {
      setPending(null);
    }
  }

  async function jump(hit: (typeof staleHits)[number]) {
    if (pending) return;
    setPending('jump');
    try {
      if (
        await send({
          type: 'open_course_episode',
          episodeId: hit.episodeId,
          seekToTick: hit.startTick,
        })
      )
        close();
    } finally {
      setPending(null);
    }
  }

  return (
    <Dialog title="课程出处反查" close={close} size="wide">
      <div className={s.scanHeader}>
        <p role="status">
          {lastScannedAt ? (
            <>
              上次扫描{' '}
              <time dateTime={lastScannedAt}>{SCAN_TIME.format(new Date(lastScannedAt))}</time>
            </>
          ) : (
            '尚未扫描'
          )}
        </p>
        <Button variant="subtle" onClick={scan} disabled={pending !== null}>
          {pending === 'scan' ? '正在扫描…' : lastScannedAt ? '重新扫描全课出处' : '扫描全课出处'}
        </Button>
      </div>
      {missingCount > 0 && <p className={s.license}>{missingCount} 节课目录缺失</p>}
      {staleHits.length === 0 ? (
        <p className={s.empty}>
          {lastScannedAt ? '未发现过期出处' : '扫描后查看受源变更影响的片段。'}
        </p>
      ) : (
        <div className={s.hitGroups} aria-busy={pending === 'scan'}>
          {[...hitsByEpisode].map(([episodeId, hits]) => (
            <section key={episodeId} className={s.hitGroup}>
              <h3>
                {hits[0]?.episodeTitle} <small>{hits.length} 处待核对</small>
              </h3>
              <ul className={s.hits}>
                {hits.map((hit) => (
                  <li key={JSON.stringify([hit.clipId, hit.provenanceId])}>
                    <Button className={s.hit} disabled={pending !== null} onClick={() => jump(hit)}>
                      <span className={s.timecode}>{timecode(hit.startTick)}</span>
                      <span className={s.hitCopy}>
                        <strong>{sourceText(hit.source)}</strong>
                        <small>{[hit.clipTitle, hit.reason].filter(Boolean).join(' · ')}</small>
                      </span>
                      <Badge>{SOURCE_LABELS[hit.source.kind]}</Badge>
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </Dialog>
  );
}

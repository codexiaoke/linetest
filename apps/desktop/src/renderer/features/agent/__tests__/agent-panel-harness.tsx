import { renderToStaticMarkup } from 'react-dom/server';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { fixture } from '../../../shared/testing';
import { AgentPanel } from '../AgentPanel';
import type { Card } from '../review/card-responses';

export const noopSend: Send = async () => true;

export function reviewView(titles: [string, string][]) {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error();
  const track = view.work.tracks[0];
  const clip = track?.clips[0];
  if (!track || !clip) throw Error();
  return {
    ...view,
    work: {
      ...view.work,
      tracks: [{ ...track, clips: titles.map(([id, title]) => ({ ...clip, id, title })) }],
    },
  };
}

export function renderDirector(snapshot: WorkbenchSnapshot, sender: Send = noopSend) {
  return renderToStaticMarkup(
    <AgentPanel
      snapshot={snapshot}
      send={sender}
      clip={undefined}
      selection={undefined}
      clearSelection={() => {}}
      frame={0}
    />,
  );
}

export function emptyDirector() {
  const base = fixture('base');
  if (base.view.status !== 'base') throw new Error('缺少作品');
  const work = {
    ...base.view.work,
    tracks: base.view.work.tracks.map((t) => ({ ...t, clips: [] })),
  };
  return { ...base, view: { ...base.view, work }, session: { ...base.session, messages: [] } };
}

export const firstPlanCard: Card = {
  reviewVersion: 'd'.repeat(64),
  cardId: '12345678-a',
  summary: '添加片头',
  commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
  plan: { id: 'p', title: '海岸来信', index: 1, dependsOn: [] },
  status: 'pending',
  tunableParams: [],
  stagingScenePaths: [],
};

export const lastPlanCard: Card = {
  ...firstPlanCard,
  cardId: '23456789-b',
  summary: '加入片头字',
  plan: { id: 'p', title: '海岸来信', index: 2, dependsOn: [firstPlanCard.cardId] },
};

export const planCards = [firstPlanCard, lastPlanCard];

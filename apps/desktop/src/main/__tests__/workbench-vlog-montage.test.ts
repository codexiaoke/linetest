import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { sha256 } from '../scene-files.js';
import { AutoEditBranches } from '@linetest/contracts';
import { callDirector, currentWork, withMediaWork } from './media-fixtures.js';

it('快剪提案不改清单，接受后支持单步撤销重做，整组拒绝定稿冲突', async () => {
  await withMediaWork(async (host, directory, root) => {
    await host.dispatch({
      type: 'command',
      command: {
        type: 'register_asset',
        asset: {
          id: 'sea',
          kind: 'video',
          sha256: sha256('sea'),
          location: { kind: 'external', path: join(root, 'private-source', '海岸.mp4') },
          durationTicks: 960000,
          licenseStatus: 'owned',
        },
      },
    });
    const files = () =>
      ['assets', 'scenes']
        .flatMap((folder) =>
          readdirSync(join(directory, folder), { recursive: true, encoding: 'utf8' }),
        )
        .sort();
    const before = currentWork(host),
      manifest = readFileSync(join(directory, 'linetest.json')),
      prior = files();
    const options = {
      clips: [
        { assetId: 'sea', cameraRec: {} },
        { assetId: 'sea', polaroidNote: { title: '海风' } },
      ],
      openingTitle: { title: '海边旅行' },
      letterbox: {},
    };
    const apply = { kind: 'vlog_montage', summary: '旅行快剪', ...options };
    const { card, ...preview } = AutoEditBranches.vlog_montage.output.parse(
      await callDirector(host, 'propose_auto_edit', apply),
    );
    expect(preview).toMatchObject({
      clipCount: 2,
      bpm: 120,
      overlayCount: 4,
      clips: [{ title: '海岸.mp4' }, { transitionKind: 'film_flash' }],
    });
    expect(JSON.stringify(preview)).not.toMatch(/private-source|assets\/|scenes\//u);
    expect(
      files().filter(
        (path) => !path.includes('.staging/') && !path.includes('audio-package-draft-'),
      ),
    ).toEqual(prior);
    expect(readFileSync(join(directory, 'linetest.json'))).toEqual(manifest);
    await expect(
      callDirector(host, 'propose_auto_edit', { ...apply, clips: [] }),
    ).rejects.toThrow();
    await host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'accept' });
    const after = currentWork(host);
    const main = after.tracks.find((t) => t.kind === 'main')?.clips[0];
    assert(main);
    expect(after.tracks.find((t) => t.kind === 'main')?.clips.at(-1)?.range.endTick).toBe(
      preview.endTick,
    );
    expect(files().some((path) => path.includes('audio-package-draft-'))).toBe(false);
    expect(after.assets.filter((a) => a.kind === 'audio')).toHaveLength(3);
    await host.dispatch({ type: 'undo' });
    expect(currentWork(host)).toEqual(before);
    await host.dispatch({ type: 'redo' });
    expect(currentWork(host)).toEqual(after);
    await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: main.id } });
    const locked = currentWork(host),
      archived = files();
    await expect(
      callDirector(host, 'propose_auto_edit', { ...apply, startTick: 0 }),
    ).rejects.toThrow('定稿');
    expect(currentWork(host)).toEqual(locked);
    expect(files()).toEqual(archived);
    await host.dispatch({ type: 'close_work' });
    await expect(callDirector(host, 'propose_auto_edit', apply)).rejects.toThrow('请先打开作品');
  });
});

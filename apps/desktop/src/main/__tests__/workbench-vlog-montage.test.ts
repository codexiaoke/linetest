import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { EditProposalSchema } from '@linetest/contracts';
import { currentWork, withMediaWork } from './media-fixtures.js';
import { WorkEditor } from '../work-editor.js';
import { sha256 } from '../scene-files.js';

it('预览不写盘，直接快剪支持单步撤销重做，并整组拒绝定稿冲突和试看态', async () => {
  let editor: WorkEditor | undefined;
  await withMediaWork(
    async (host, directory, root) => {
      assert(editor);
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
      const preview = await host.previewVlogMontage(options);
      expect(preview).toMatchObject({
        clipCount: 2,
        bpm: 120,
        overlayCount: 4,
        clips: [{ title: '海岸.mp4' }, { transitionKind: 'film_flash' }],
      });
      expect(JSON.stringify(preview)).not.toMatch(/private-source|assets\/|scenes\//u);
      expect(files()).toEqual(prior);
      expect(readFileSync(join(directory, 'linetest.json'))).toEqual(manifest);
      await expect(host.previewVlogMontage({ clips: [] })).rejects.toThrow();
      const apply = { type: 'apply_vlog_montage', ...options };
      await host.dispatch(apply);
      const after = currentWork(host);
      const main = after.tracks.find((t) => t.kind === 'main')?.clips[0];
      assert(main);
      expect(after.tracks.find((t) => t.kind === 'main')?.clips.at(-1)?.range.endTick).toBe(
        preview.endTick,
      );
      expect(files()).toContain('sfx-whoosh.wav');
      expect(after.assets.filter((a) => a.kind === 'audio')).toHaveLength(3);
      await host.dispatch({ type: 'undo' });
      expect(currentWork(host)).toEqual(before);
      await host.dispatch({ type: 'redo' });
      expect(currentWork(host)).toEqual(after);
      await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: main.id } });
      const locked = currentWork(host),
        archived = files();
      await expect(host.dispatch({ ...apply, startTick: 0 })).rejects.toThrow('定稿');
      const card = editor.propose(
        EditProposalSchema.parse({
          summary: '切换画幅',
          commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
        }),
        { requireReview: true },
      );
      await host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'preview' });
      await expect(host.dispatch(apply)).rejects.toThrow('试看');
      await host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'end_preview' });
      expect(currentWork(host)).toEqual(locked);
      expect(files()).toEqual(archived);
      await host.dispatch({ type: 'close_work' });
      await expect(host.previewVlogMontage(options)).rejects.toThrow('请先打开作品');
    },
    { createWorkEditor: (...args) => (editor = new WorkEditor(...args)) },
  );
});

import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClipSchema, type SpeechProfile, type WorkbenchSnapshot } from '@linetest/contracts';
import { vi } from 'vitest';
import { applyFixture } from '../../__tests__/fixtures/media-fixtures.js';
import { pcm16ToWav } from '../../domains/speech/tts/speech-gateway.js';
import { AppConfigStore } from '../../infra/config/config-store.js';
import { WorkbenchHostController } from '../workbench-controller.js';

export const profile = (id = 'speech-a'): SpeechProfile => ({
  id,
  name: id,
  enabled: true,
  driver: 'openai_compat',
  voice: id,
  baseUrl: 'https://speech.example.test/v1',
  apiKey: 'test-key-' + id,
});

export const wav = (seconds: number, fill = 15) =>
  pcm16ToWav(Buffer.alloc(seconds * 16_000, fill), 8000);

export async function withHost(
  run: (
    host: WorkbenchHostController,
    directory: string,
    config: AppConfigStore,
    root: string,
  ) => Promise<void>,
  options: ConstructorParameters<typeof WorkbenchHostController>[0] = {},
) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-audio-wiring-')));
  const config = new AppConfigStore(join(root, 'config'));
  const host = new WorkbenchHostController({ ...options, config });
  try {
    await run(host, join(root, 'work'), config, root);
  } finally {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
}

export function opened(snapshot: WorkbenchSnapshot) {
  if (snapshot.view.status === 'empty') throw new Error('缺少作品');
  return snapshot.view;
}

export function cards(host: WorkbenchHostController) {
  return host
    .getSnapshot()
    .session.messages.flatMap(({ items }) =>
      items.flatMap((item) => (item.kind === 'modification' ? [item.card] : [])),
    );
}

export async function addVoice(
  host: WorkbenchHostController,
  id: string,
  startTick: number,
  endTick: number,
) {
  applyFixture(host, {
    type: 'add_clip',
    trackId: 'voice',
    clip: ClipSchema.parse({
      id,
      title: id,
      range: { startTick, endTick },
      activeTakeId: 'original',
      takes: [
        { id: 'original', label: '初稿', payload: { kind: 'narration', text: id, words: [] } },
      ],
    }),
  });
}

export function voice(host: WorkbenchHostController, id: string) {
  const clip = opened(host.getSnapshot())
    .work.tracks.find(({ kind }) => kind === 'voice')
    ?.clips.find((item) => item.id === id);
  if (!clip) throw new Error('缺少旁白 ' + id);
  return clip;
}

export function fakeSpeech() {
  return vi.fn<typeof fetch>(async (_url, init) => {
    const body = typeof init?.body === 'string' ? init.body : '';
    return new Response(Uint8Array.from(wav(2, body.includes('speech-b') ? 16 : 15)));
  });
}

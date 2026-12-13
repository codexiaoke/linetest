import { expect, it } from 'vitest';
import { MediaPayloadSchema, VideoToolSchemas, WorkDocumentSchema } from '../src/index.js';
import { asset, clip, work } from './fixtures.js';

const movie = { ...asset, kind: 'video', id: 'v', sha256: 'b'.repeat(64) };
const media = { kind: 'media', assetId: 'v', stream: 'visual' };
const on = { mode: 'on', assetId: 'voice' };
const take = (sourceAudio: unknown) => ({
  id: 'a',
  label: '画面',
  payload: { ...media, sourceAudio },
});

it('只有视频画面可以引用已登记的归档原声，旧清单不补开关', () => {
  expect(MediaPayloadSchema.parse(media)).not.toHaveProperty('sourceAudio');
  const parse = (sourceAudio: unknown, kind = 'video') =>
    WorkDocumentSchema.parse({
      ...work,
      assets: [asset, { ...movie, kind }],
      tracks: [
        { id: 'm', kind: 'main', title: '主画', clips: [{ ...clip, takes: [take(sourceAudio)] }] },
      ],
    });
  expect(() => parse(on)).not.toThrow();
  expect(() => parse({ mode: 'off' })).not.toThrow();
  for (const sourceAudio of [on, { mode: 'off' }]) {
    expect(() => parse(sourceAudio, 'image')).toThrow('只有视频素材');
    expect(() => MediaPayloadSchema.parse({ ...media, stream: 'audio', sourceAudio })).toThrow(
      '只有视频画面',
    );
  }
  for (const assetId of ['v', 'missing'])
    expect(() => parse({ mode: 'on', assetId })).toThrow('已归档音频');
  expect(() => parse({ mode: 'on' })).toThrow();
  expect(() => parse({ ...on, mode: 'off' })).toThrow();
});

it.each(['add_take', 'add_clip'])('%s 的原声素材标识只允许宿主绑定', (type) => {
  const parse = (sourceAudio: unknown) =>
    VideoToolSchemas.propose_timeline_edit.input.parse({
      summary: '放入视频',
      commands: [
        type === 'add_clip'
          ? { type, trackId: 'main', clip: { ...clip, takes: [take(sourceAudio)] } }
          : { type, clipId: 'intro', take: take(sourceAudio) },
      ],
    });
  for (const mode of ['on', 'off']) {
    expect(() => parse({ mode })).not.toThrow();
    expect(() => parse({ mode, assetId: 'voice' })).toThrow('原声 assetId 只能由宿主填写');
  }
});

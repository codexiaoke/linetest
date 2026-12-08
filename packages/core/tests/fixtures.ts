import {
  ClipSchema,
  WorkDocumentSchema,
  type AssetRecord,
  type Clip,
  type ClipPayload,
  type NarrationPayload,
  type Track,
  type Transform,
  type WorkDocument,
} from '@linetest/contracts';

export const asset: AssetRecord = {
  id: 'asset',
  kind: 'video',
  sha256: '1'.repeat(64),
  location: { kind: 'archived', path: 'assets/示例.mp4' },
  licenseStatus: 'unconfirmed',
};

export const narration: NarrationPayload = {
  kind: 'narration',
  text: '甲乙',
  words: [
    { id: 'first', text: '甲', startTick: 10, endTick: 30 },
    { id: 'second', text: '乙', startTick: 55, endTick: 70 },
  ],
};

export const primitive: ClipPayload = {
  kind: 'primitive_scene',
  objects: [{ kind: 'math_formula', id: 'eq', latex: 'x' }],
  actions: [],
};

export const transform: Transform = {
  x: 0,
  y: 0,
  width: 1,
  height: 1,
  rotationDegrees: 0,
  opacity: 1,
  blendMode: 'normal',
  fit: 'contain',
};

export function clip(id: string, startTick = 0, payload: ClipPayload = narration): Clip {
  return ClipSchema.parse({
    id,
    title: id,
    range: { startTick, endTick: startTick + 100 },
    takes: [{ id: 'a', label: '初稿', payload }],
    activeTakeId: 'a',
  });
}
export function track(id: string, kind: Track['kind'], ...clips: Clip[]): Track {
  return { id, title: id, kind, clips };
}
export function work(...tracks: Track[]): WorkDocument {
  return WorkDocumentSchema.parse({
    schemaVersion: 1,
    metadata: { id: 'test', title: '测试' },
    aspectRatio: '16:9',
    fps: { numerator: 24000, denominator: 1001 },
    visualTheme: {
      foreground: '#010101',
      background: '#ffffff',
      accent: '#233445',
      fontFamily: '合成字体',
    },
    tracks,
    assets: [],
    transitions: [],
    annotations: [],
  });
}
export function getClip(doc: WorkDocument, id: string): Clip {
  const found = doc.tracks.flatMap((t) => t.clips).find((c) => c.id === id);
  if (!found) throw new Error(`测试作品缺少 ${id}`);
  return found;
}

import { createMediaClip, type AssetRecord, type CaptureEvents } from '@linetest/contracts';
import { fixture } from './fixture';

/** 合成录屏保留真实的旁车和时间轴结构，可验证预览与选中操作使用同一资产。 */
export function captureFixture() {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error('缺少合成作品');
  const asset: AssetRecord = {
    id: 'recorded',
    sha256: 'a'.repeat(64),
    licenseStatus: 'owned',
    kind: 'video',
    location: { kind: 'archived', path: 'assets/captures/demo.mp4' },
    durationTicks: 240000,
  };
  const events: CaptureEvents = {
    schemaVersion: 1,
    clicks: [
      { tick: 2500, x: 0.2, y: 0.7 },
      { tick: 65000, x: 0.8, y: 0.3 },
    ],
    idleSpans: [{ startTick: 74000, endTick: 234000 }],
  };
  const clip = createMediaClip({
    asset,
    title: '录制窗口',
    startTick: 0,
    id: 'intro',
    takeId: 'take',
  });
  clip.effects.push({
    id: 'cursor',
    kind: 'cursor',
    smoothing: 0.6,
    showClicks: true,
    range: clip.range,
  });
  const work = {
    ...view.work,
    assets: [asset],
    tracks: view.work.tracks.map((t) => (t.kind === 'main' ? { ...t, clips: [clip] } : t)),
  };
  return { asset, events, clip, view: { ...view, work } };
}

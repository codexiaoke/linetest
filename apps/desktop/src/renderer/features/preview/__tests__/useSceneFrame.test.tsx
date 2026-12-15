import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { PreparedWorkScenes, ProjectedWork } from '@linetest/scene-runtime';
import * as media from '../useMediaFrames';
import { STALE_FRAME_HOLD_MS, useSceneFrame } from '../useSceneFrame';
import {
  createPreviewWork,
  installReactDomShim,
  restoreReactDomShim,
} from './mini-dom-test-helpers';

function Harness(props: {
  work: ProjectedWork;
  scene: PreparedWorkScenes;
  frame: number;
  playing?: boolean;
  onState: (state: ReturnType<typeof useSceneFrame>) => void;
}) {
  const state = useSceneFrame({
    work: props.work,
    scene: props.scene,
    playhead: props.frame,
    playing: props.playing ?? false,
    viewport: { aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 },
    report: vi.fn(),
  });
  props.onState(state);
  return <div>{state.svg}</div>;
}

afterEach(() => restoreReactDomShim());

it('等待少于 STALE_FRAME_HOLD_MS 时保持旧帧，超过上限切到「素材帧待解码」，等待结束后恢复正常逻辑', async () => {
  expect(STALE_FRAME_HOLD_MS).toBe(1_000);
  vi.useFakeTimers();
  const { container } = installReactDomShim();
  const { assetId, work, scene } = await createPreviewWork('hold-cap');
  const frame30Image = `data:image/jpeg;base64,${btoa('FRAME-30')}`;
  const frame360Image = `data:image/jpeg;base64,${btoa('FRAME-360')}`;
  const frame420Image = `data:image/jpeg;base64,${btoa('FRAME-420')}`;

  let currentMedia: ReturnType<typeof media.useMediaFrames> = {
    pending: false,
    frames: { [assetId]: { 30: frame30Image } },
    sizes: { [assetId]: { widthPx: 1920, heightPx: 1080 } },
  };
  vi.spyOn(media, 'useMediaFrames').mockImplementation(() => currentMedia);

  let latest: ReturnType<typeof useSceneFrame> | undefined;
  const onState = (state: ReturnType<typeof useSceneFrame>) => {
    latest = state;
  };
  const root = createRoot(container);

  try {
    // 1. F30 解码就绪，画面显示 F30
    await act(async () => {
      root.render(<Harness work={work} scene={scene} frame={30} onState={onState} />);
    });
    expect(latest?.svg).toContain(frame30Image);
    expect(latest?.svg).not.toContain('素材帧待解码');
    expect(latest?.scene).toBe(scene);

    // 2. 拖到 F180 进入等待（pending=true）：500 ms 后继续拖到 F360 会重置单请求计时器，
    //    在 F360 上等待满 999 ms 仍保持 F30 旧帧，满 1000 ms 才切到占位
    currentMedia = { pending: true, frames: {}, sizes: {} };
    await act(async () => {
      root.render(<Harness work={work} scene={scene} frame={180} onState={onState} />);
    });
    expect(latest?.svg).toContain(frame30Image);
    expect(latest?.svg).not.toContain('素材帧待解码');

    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    // 请求帧变化（F180 -> F360）时重置单个取帧请求的滞留计时器
    await act(async () => {
      root.render(<Harness work={work} scene={scene} frame={360} onState={onState} />);
    });
    await act(async () => {
      vi.advanceTimersByTime(STALE_FRAME_HOLD_MS - 1);
    });
    expect(latest?.svg).toContain(frame30Image);
    expect(latest?.svg).not.toContain('素材帧待解码');

    // 3. F360 单个请求挂起到达 1000 ms：切到当前帧不含媒体帧的「素材帧待解码」占位，不再显示 F30
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(latest?.svg).toContain('素材帧待解码');
    expect(latest?.svg).not.toContain(frame30Image);
    expect(latest?.scene).toBe(scene);

    // 4. 等待结束后恢复正常逻辑：显示 F360 真实画面，且下次等待重新享有完整 1000 ms 旧帧窗口
    currentMedia = {
      pending: false,
      frames: { [assetId]: { 360: frame360Image } },
      sizes: { [assetId]: { widthPx: 1920, heightPx: 1080 } },
    };
    await act(async () => {
      root.render(<Harness work={work} scene={scene} frame={360} onState={onState} />);
    });
    expect(latest?.svg).toContain(frame360Image);
    expect(latest?.svg).not.toContain('素材帧待解码');

    // 再次拖动到 F420 进入等待：前 999 ms 保持 F360 旧帧，第 1000 ms 切占位，完成后显示 F420
    currentMedia = { pending: true, frames: {}, sizes: {} };
    await act(async () => {
      root.render(<Harness work={work} scene={scene} frame={420} onState={onState} />);
    });
    await act(async () => {
      vi.advanceTimersByTime(STALE_FRAME_HOLD_MS - 1);
    });
    expect(latest?.svg).toContain(frame360Image);
    expect(latest?.svg).not.toContain('素材帧待解码');

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(latest?.svg).toContain('素材帧待解码');
    expect(latest?.svg).not.toContain(frame360Image);

    currentMedia = {
      pending: false,
      frames: { [assetId]: { 420: frame420Image } },
      sizes: { [assetId]: { widthPx: 1920, heightPx: 1080 } },
    };
    await act(async () => {
      root.render(<Harness work={work} scene={scene} frame={420} onState={onState} />);
    });
    expect(latest?.svg).toContain(frame420Image);
    expect(latest?.svg).not.toContain('素材帧待解码');
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
});

it('首帧等待与换场景等待超过 STALE_FRAME_HOLD_MS 时保持既有行为不变', async () => {
  vi.useFakeTimers();
  const { container } = installReactDomShim();
  const sceneA = await createPreviewWork('scene-a');
  const sceneB = await createPreviewWork('scene-b');
  const frameAImage = `data:image/jpeg;base64,${btoa('SCENE-A-FRAME')}`;

  let currentMedia: ReturnType<typeof media.useMediaFrames> = {
    pending: true,
    frames: {},
    sizes: {},
  };
  vi.spyOn(media, 'useMediaFrames').mockImplementation(() => currentMedia);

  let latest: ReturnType<typeof useSceneFrame> | undefined;
  const onState = (state: ReturnType<typeof useSceneFrame>) => {
    latest = state;
  };
  const root = createRoot(container);

  try {
    // 1. 首帧等待（尚无历史完整帧）：超过 1000 ms 仍不提前输出占位文档
    await act(async () => {
      root.render(<Harness work={sceneA.work} scene={sceneA.scene} frame={0} onState={onState} />);
    });
    await act(async () => {
      vi.advanceTimersByTime(STALE_FRAME_HOLD_MS + 500);
    });
    expect(latest?.svg).toBe('');
    expect(latest?.scene).toBeUndefined();

    // 2. 场景 A 首帧就绪后切换到场景 B 并等待超过 1000 ms：仍保持场景 A 避免提前切换 iframe key
    currentMedia = {
      pending: false,
      frames: { [sceneA.assetId]: { 0: frameAImage } },
      sizes: { [sceneA.assetId]: { widthPx: 1920, heightPx: 1080 } },
    };
    await act(async () => {
      root.render(<Harness work={sceneA.work} scene={sceneA.scene} frame={0} onState={onState} />);
    });
    expect(latest?.svg).toContain(frameAImage);
    expect(latest?.scene).toBe(sceneA.scene);

    currentMedia = { pending: true, frames: {}, sizes: {} };
    await act(async () => {
      root.render(<Harness work={sceneB.work} scene={sceneB.scene} frame={0} onState={onState} />);
    });
    await act(async () => {
      vi.advanceTimersByTime(STALE_FRAME_HOLD_MS + 500);
    });
    expect(latest?.svg).toContain(frameAImage);
    expect(latest?.scene).toBe(sceneA.scene);
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
});

it('帧号不停变化、持续 3 秒的连续拖动全程保留最后一张完整画面，不出现占位', async () => {
  vi.useFakeTimers();
  const { container } = installReactDomShim();
  const { assetId, work, scene } = await createPreviewWork('continuous-scrub');
  const frame10Image = `data:image/jpeg;base64,${btoa('FRAME-10')}`;

  let currentMedia: ReturnType<typeof media.useMediaFrames> = {
    pending: false,
    frames: { [assetId]: { 10: frame10Image } },
    sizes: { [assetId]: { widthPx: 1920, heightPx: 1080 } },
  };
  vi.spyOn(media, 'useMediaFrames').mockImplementation(() => currentMedia);

  let latest: ReturnType<typeof useSceneFrame> | undefined;
  const onState = (state: ReturnType<typeof useSceneFrame>) => {
    latest = state;
  };
  const root = createRoot(container);

  try {
    await act(async () => {
      root.render(<Harness work={work} scene={scene} frame={10} onState={onState} />);
    });
    expect(latest?.svg).toContain(frame10Image);
    expect(latest?.svg).not.toContain('素材帧待解码');

    // 模拟每 200 ms 切换一次目标帧，持续 3000 ms（远超 1000 ms 上限）
    currentMedia = { pending: true, frames: {}, sizes: {} };
    for (let step = 1; step <= 15; step += 1) {
      await act(async () => {
        root.render(<Harness work={work} scene={scene} frame={10 + step * 15} onState={onState} />);
      });
      await act(async () => {
        vi.advanceTimersByTime(200);
      });
      expect(latest?.svg).toContain(frame10Image);
      expect(latest?.svg).not.toContain('素材帧待解码');
    }
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
});

it('连续拖动后停在某一帧挂起 1 秒时切到「素材帧待解码」占位', async () => {
  vi.useFakeTimers();
  const { container } = installReactDomShim();
  const { assetId, work, scene } = await createPreviewWork('scrub-then-stall');
  const frame20Image = `data:image/jpeg;base64,${btoa('FRAME-20')}`;

  let currentMedia: ReturnType<typeof media.useMediaFrames> = {
    pending: false,
    frames: { [assetId]: { 20: frame20Image } },
    sizes: { [assetId]: { widthPx: 1920, heightPx: 1080 } },
  };
  vi.spyOn(media, 'useMediaFrames').mockImplementation(() => currentMedia);

  let latest: ReturnType<typeof useSceneFrame> | undefined;
  const onState = (state: ReturnType<typeof useSceneFrame>) => {
    latest = state;
  };
  const root = createRoot(container);

  try {
    await act(async () => {
      root.render(<Harness work={work} scene={scene} frame={20} onState={onState} />);
    });
    expect(latest?.svg).toContain(frame20Image);

    // 先连续拖动 1.5 秒（每 300 ms 换一帧），全程保持 F20
    currentMedia = { pending: true, frames: {}, sizes: {} };
    for (let step = 1; step <= 5; step += 1) {
      await act(async () => {
        root.render(<Harness work={work} scene={scene} frame={20 + step * 20} onState={onState} />);
      });
      await act(async () => {
        vi.advanceTimersByTime(300);
      });
      expect(latest?.svg).toContain(frame20Image);
      expect(latest?.svg).not.toContain('素材帧待解码');
    }

    // 停在 F240：挂起 999 ms 时仍保持 F20，满 1000 ms 切到占位
    await act(async () => {
      root.render(<Harness work={work} scene={scene} frame={240} onState={onState} />);
    });
    await act(async () => {
      vi.advanceTimersByTime(STALE_FRAME_HOLD_MS - 1);
    });
    expect(latest?.svg).toContain(frame20Image);
    expect(latest?.svg).not.toContain('素材帧待解码');

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(latest?.svg).toContain('素材帧待解码');
    expect(latest?.svg).not.toContain(frame20Image);
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
});

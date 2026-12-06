import { expect, it, vi } from 'vitest';
import { CaptureBridge } from '../capture-bridge';
import { captureFixture } from '../../testing';

it('同一作品、指纹的在途与完成事件共享，不同指纹和作品重新读取', async () => {
  const { asset, events } = captureFixture();
  const readCaptureEvents = vi.fn(async () => events);
  const bridge = new CaptureBridge({ readCaptureEvents }, vi.fn());
  const pending = bridge.readCaptureEvents(asset);
  expect(bridge.readCaptureEvents(asset)).toBe(pending);
  await pending;
  await bridge.readCaptureEvents(asset);
  expect(readCaptureEvents).toHaveBeenCalledExactlyOnceWith(asset.id);
  await bridge.readCaptureEvents({ ...asset, sha256: 'b'.repeat(64) });
  await new CaptureBridge({ readCaptureEvents }, vi.fn()).readCaptureEvents(asset);
  expect(readCaptureEvents).toHaveBeenCalledTimes(3);
});
it('跳过普通归档与外部素材，读取失败后可以重试', async () => {
  const { asset, events } = captureFixture();
  const readCaptureEvents = vi.fn(async () => events).mockRejectedValueOnce(Error('读取失败'));
  const bridge = new CaptureBridge({ readCaptureEvents }, vi.fn());
  await bridge.readCaptureEvents({
    ...asset,
    location: { kind: 'archived', path: 'assets/demo.mp4' },
  });
  await bridge.readCaptureEvents({
    ...asset,
    location: { kind: 'external', path: '/tmp/assets/captures/demo.mp4' },
  });
  expect(readCaptureEvents).not.toHaveBeenCalled();
  await expect(bridge.readCaptureEvents(asset)).rejects.toThrow('读取失败');
  await bridge.readCaptureEvents(asset);
  expect(Array.from(bridge.snapshot().values())).toEqual([events]);
});

it('窗口枚举保留原生权限诊断，去掉 Electron 和命令行的包装文本', async () => {
  const reason = '请允许屏幕录制后重试。';
  const listCaptureWindows = vi
    .fn()
    .mockRejectedValue(
      Error(
        "Error invoking remote method 'workbench:capture-windows': Error: Command failed: mac-capture list-windows\n" +
          reason +
          '\n',
      ),
    );
  const bridge = new CaptureBridge({ listCaptureWindows }, vi.fn());
  await expect(bridge.listCaptureWindows()).rejects.toMatchObject({ message: reason });
});

import { expect, it, vi } from 'vitest';
import { prepareSubagentMessage, type SubagentRunInput } from '../orchestration/subagent-input.js';
import { SubagentActivityTracker } from '../orchestration/subagent-tools.js';

const first = { batch: [{ atSec: [0] }, { atSec: [0.1] }] };
const second = { batch: [{ atSec: [1] }, { atSec: [1.1] }] };
const receipt = {
  mode: 'batch',
  frames: [0, 3].map((frameIndex) => ({ frameIndex, timeSec: frameIndex / 30, issues: [] })),
  sheets: ['YQ==', 'Yg=='].map((data) => ({
    frameCount: 1,
    image: { mimeType: 'image/jpeg', data },
  })),
};

function setup() {
  const controller = new AbortController();
  const observe = vi.fn();
  const input: SubagentRunInput = {
    id: 'test',
    task: '只查两段',
    role: 'review',
    signal: controller.signal,
    clean: (s) => s,
    onProgress: vi.fn(),
    recheck: { requests: [first, second], observe },
  };
  const tracker = new SubagentActivityTracker(input.clean, observe);
  const executor = { webEnabled: false, callVideoTool: vi.fn(async () => receipt) };
  return { controller, input, tracker, executor, observe };
}

it('多批复查只提前取第一批，余下参数交给模型，快照不留图片', async () => {
  const { input, tracker, executor, observe } = setup();
  const message = await prepareSubagentMessage(input, true, executor, tracker);
  expect(executor.callVideoTool).toHaveBeenCalledExactlyOnceWith(
    'preview_canvas',
    expect.objectContaining(first),
    input.signal,
  );
  expect(message.images.map((i) => i.data)).toEqual(['YQ==', 'Yg==']);
  expect(observe).toHaveBeenCalledExactlyOnceWith(receipt);
  expect(message.text).toContain(JSON.stringify(second));
  expect(message.text).not.toContain(JSON.stringify(first));
  expect(JSON.stringify(tracker.snapshot())).not.toMatch(/YQ==|Yg==/u);
  expect(tracker.snapshot().items).toMatchObject([{ status: 'completed', name: 'preview_canvas' }]);
});

it('不完整的首批不能计为已看，所有请求仍可补取', async () => {
  const { input, tracker, executor, observe } = setup();
  executor.callVideoTool.mockResolvedValueOnce({ ...receipt, sheets: receipt.sheets.slice(1) });
  const message = await prepareSubagentMessage(input, true, executor, tracker);
  expect(message.images).toEqual([]);
  expect(message.text).toContain(JSON.stringify(first));
  expect(message.text).toContain(JSON.stringify(second));
  expect(observe).not.toHaveBeenCalled();
  expect(tracker.snapshot().items).toMatchObject([{ status: 'failed' }]);
});

it('取图期间被取消就结束，不启动模型或把中断降级为补图', async () => {
  const { controller, input, tracker, executor, observe } = setup();
  executor.callVideoTool.mockImplementationOnce(async () => {
    controller.abort(new Error('取消复查'));
    return receipt;
  });
  await expect(prepareSubagentMessage(input, true, executor, tracker)).rejects.toThrow('取消复查');
  expect(observe).not.toHaveBeenCalled();
});

it('只有主动选择全片初审且通道支持图片时，才发送当前全景并保留帧号和时间', async () => {
  const { input, executor, tracker } = setup();
  const task: SubagentRunInput = {
    id: input.id,
    role: 'review',
    task: '看全片',
    signal: input.signal,
    clean: input.clean,
    onProgress: input.onProgress,
  };
  const overview = { ...task, overview: true };
  await prepareSubagentMessage(task, true, executor, tracker);
  await prepareSubagentMessage(overview, false, executor, tracker);
  expect(executor.callVideoTool).not.toHaveBeenCalled();
  const source = {
    webEnabled: false,
    callVideoTool: vi.fn(async () => ({
      mode: 'storyboard',
      frames: receipt.frames.map((f) => ({ ...f, clipTitle: '片段标题' })),
      contactSheet: receipt.sheets[0]?.image,
    })),
  };
  const msg = await prepareSubagentMessage(overview, true, source, tracker);
  expect(source.callVideoTool).toHaveBeenCalledExactlyOnceWith(
    'preview_canvas',
    expect.objectContaining({ sampleCount: 12, strategy: 'uniform' }),
    input.signal,
  );
  expect(msg.images.map((i) => i.data)).toEqual(['YQ==']);
  expect(msg.text).toContain('"frameIndex":3');
  expect(msg.text).toContain('"timeSec":0.1');
  expect(msg.text).not.toContain('"issues":[]');
  expect(msg.text).not.toMatch(/YQ==|片段标题/u);
  tracker.appendText('已看全景');
  expect(tracker.result('review').text).toBe('已看全景');
});

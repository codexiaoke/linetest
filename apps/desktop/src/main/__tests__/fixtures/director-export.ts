import { VideoToolSchemas } from '@linetest/contracts';

/** 集成测试和 Electron 验收入口同导演一样，只通过任务编号取得成片。 */
export async function waitForVideo(call: (input: object) => Promise<unknown>, input: object) {
  const { output } = VideoToolSchemas.export_work;
  let result = output.parse(await call(input));
  while ('status' in result) {
    if (result.status === 'completed') return result;
    if (result.status === 'failed') throw new Error(result.message);
    if (result.status === 'cancelled') throw new Error('任务已取消');
    result = output.parse(await call({ kind: 'status', jobId: result.jobId }));
  }
  throw new Error('缺少导出任务回执');
}

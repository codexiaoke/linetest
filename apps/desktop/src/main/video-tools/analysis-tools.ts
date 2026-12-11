import { TICKS_PER_SECOND, VideoToolSchemas } from '@linetest/contracts';
import { awaitToolJob, type ToolContext } from './tool-context.js';

/** 查询只使用已经完成的分析，不等待后台队列。宿主文件名与缓存位置均不进入返回值。 */
export async function inspectAssetTool(ctx: ToolContext, input: unknown) {
  const { assetId, include } = VideoToolSchemas.inspect_asset.input.parse(input);
  const service = ctx.services.analysis;
  const analysis = service?.status(assetId);
  const asset = ctx.work.assets.find((a) => a.id === assetId);
  if (!analysis || !asset || !service) throw new Error('素材未登记或理解服务未就绪');
  const result = analysis.status === 'done' ? service.understanding(assetId) : undefined;
  const base = { assetId, analysis, durationTicks: result?.durationTicks ?? asset.durationTicks };
  if (!result) return VideoToolSchemas.inspect_asset.output.parse(base);
  const transcript = result.transcript;
  const engine = transcript.status === 'done' ? transcript.result.engine : undefined;
  const sheet =
    include?.keyframes !== false && result.keyframes.length
      ? await awaitToolJob(
          ctx,
          ctx.queue.enqueue({ kind: 'inspect_frames', title: '查看素材关键帧拼图' }, (signal) =>
            service.contactSheet(assetId, signal),
          ),
        )
      : {};
  return VideoToolSchemas.inspect_asset.output.parse({
    ...base,
    ...sheet,
    shots: result.shots.map((s) => ({
      ...s,
      startSec: s.startTick / TICKS_PER_SECOND,
      endSec: s.endTick / TICKS_PER_SECOND,
    })),
    audio: result.audio,
    transcript:
      transcript.status === 'done'
        ? {
            status: transcript.status,
            // 第三方可把本机模型文件路径写入引擎元数据，工具只需显示名称。
            engine: engine && {
              name: engine.name.split(/[\\/]/).filter(Boolean).at(-1) ?? '识别引擎',
              model: engine.model.split(/[\\/]/).filter(Boolean).at(-1) ?? '本地模型',
            },
            segments: transcript.result.segments.map(({ words, ...s }) =>
              include?.words ? { ...s, words } : s,
            ),
          }
        : transcript,
  });
}

/** 原片抽帧沿用宿主任务的取消与断线机制，不需要时间轴片段或修改卡。 */
export async function inspectSourceFramesTool(ctx: ToolContext, input: unknown) {
  const { assetId, times } = VideoToolSchemas.inspect_source_frames.input.parse(input);
  const service = ctx.services.analysis;
  if (!service) throw new Error('素材理解服务未就绪');
  const sourceFrames = await awaitToolJob(
    ctx,
    ctx.queue.enqueue({ kind: 'inspect_frames', title: '抽取素材原片画面' }, (signal) =>
      service.sourceFrames(assetId, times, signal),
    ),
  );
  return VideoToolSchemas.inspect_source_frames.output.parse({ assetId, sourceFrames });
}

function normalize(text: string) {
  // 大写再小写可折叠 ß/SS 与希腊词尾 sigma，NFKC 统一兼容字符与全半角。
  return text
    .normalize('NFKC')
    .replace(/[^ı]+/gu, (part) => part.toUpperCase().toLowerCase().replace(/ς/g, 'σ'))
    .replace(/[\s\p{P}]/gu, '');
}

/** 在当前选定素材中统计转写覆盖范围，即使命中数已达上限也计入后续已转写素材。 */
export function searchAssetsTool(ctx: ToolContext, input: unknown) {
  const { assetIds, query, limit } = VideoToolSchemas.search_assets.input.parse(input);
  const needle = normalize(query);
  if (!needle) throw new Error('查询需包含空白和标点以外的文字');
  const selected = assetIds && new Set(assetIds);
  const matches = [];
  let total = 0,
    transcribed = 0;
  for (const asset of ctx.work.assets) {
    if ((selected && !selected.has(asset.id)) || (asset.kind !== 'audio' && asset.kind !== 'video'))
      continue;
    total++;
    const result = ctx.services.analysis?.understanding(asset.id);
    if (result?.transcript.status !== 'done') continue;
    transcribed++;
    const { segments } = result.transcript.result;
    for (const [i, s] of segments.entries()) {
      if (matches.length >= limit) break;
      if (normalize(s.text).includes(needle))
        matches.push({
          assetId: asset.id,
          segmentIndex: i,
          startTick: s.startTick,
          endTick: s.endTick,
          text: s.text,
          before: segments[i - 1]?.text,
          after: segments[i + 1]?.text,
        });
    }
  }
  return VideoToolSchemas.search_assets.output.parse({
    matches,
    transcribed,
    total,
    coverage: '已转写 ' + transcribed + ' 个素材 / 共 ' + total + ' 个视听素材',
  });
}

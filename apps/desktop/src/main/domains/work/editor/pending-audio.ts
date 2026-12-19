import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
} from 'node:fs';
import type { AssetRecord, EditProposal, Take, WorkDocument } from '@linetest/contracts';
import { workPath } from '../../../infra/acp-policy.js';
import { sha256 } from '../../../infra/media/scene-files.js';
import { narrationPcm } from '../../../infra/media/wav.js';
import {
  presetLicense,
  MAX_VOICE_BYTES,
  prepareVoiceExtract,
  voiceExtractId,
} from '../../speech/index.js';
import {
  audioPackageDraftId,
  cardAudioIds,
  pendingAudioPath,
  voiceExtractDraftId,
  type CardConditions,
  type VideoVoice,
} from '../storage/work-index-db.js';
import type { WorkRepository } from '../storage/work-repository.js';
import type { PreparedAudio } from './work-editor-types.js';

/** 文件句柄固定物理原件，校验链接数、上限和卡中的指纹后才提供 WAV。 */
export function readExtractFile(
  directory: string,
  relative: string,
  digest: string,
): Buffer<ArrayBuffer> {
  const path = workPath(directory, relative);
  const fd = openSync(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_VOICE_BYTES)
      throw new Error('原声文件不是有效的单链接 WAV 或已超过大小上限');
    // 固定初始分配大小，即使读取时文件增长也不会突破内存上限。
    const bytes = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!count) break;
      offset += count;
    }
    const after = fstatSync(fd);
    if (
      offset !== stat.size ||
      after.nlink !== 1 ||
      after.size !== stat.size ||
      sha256(bytes) !== digest
    )
      throw new Error('原声文件指纹已变化，请重新生成精剪卡');
    return bytes;
  } finally {
    closeSync(fd);
  }
}

function findTrackedVideoVoice(work: WorkDocument, videoId: string, enhanced: boolean) {
  for (const clip of work.tracks.flatMap((track) => track.clips)) {
    for (const { payload } of clip.takes) {
      if (payload.kind !== 'media' || payload.assetId !== videoId) continue;
      const audio = payload.sourceAudio;
      if (audio?.mode !== 'on') continue;
      // 非宿主派生的同指纹登记无法从 ID 判别版本，重新抽取后仍可按内容去重。
      const asset = work.assets.find((a) => a.id === audio.assetId);
      if (asset && asset.id === voiceExtractId(asset.sha256, enhanced)) return asset;
    }
  }
  return undefined;
}

function matchPendingCardVoice(
  repo: WorkRepository,
  card: ReturnType<WorkRepository['index']['pendingCards']>[number],
  videoSha256: string,
  enhanced: boolean,
) {
  if (card.status !== 'pending' || card.planError) return undefined;
  const conditions = repo.index.cardConditions(card.cardId);
  if (!conditions) return;
  const match =
    conditions.videoVoices?.find(
      (v) => v.videoSha256 === videoSha256 && Boolean(v.enhanced) === enhanced,
    ) ?? (enhanced ? undefined : conditions.talkingHead);
  if (match?.videoSha256 !== videoSha256) return undefined;
  const asset = repo.work.assets.find((a) => a.sha256 === match.voice.sha256);
  if (asset?.kind === 'audio' && asset.location.kind === 'archived') return { asset };
  const path = pendingAudioPath(match.voice.id);
  if (path && voiceExtractDraftId.test(match.voice.id) && cardAudioIds(card).has(match.voice.id))
    return { asset: match.voice, bytes: readExtractFile(repo.directory, path, match.voice.sha256) };
  return undefined;
}

/** 跨卡复用已经抽过的原声。待审文件只在宿主内核验后复制给独立的新卡，不共享草稿 ID。 */
export function reusableVideoVoice(repo: WorkRepository, video: AssetRecord, enhanced = false) {
  const tracked = findTrackedVideoVoice(repo.work, video.id, enhanced);
  if (tracked) return { asset: tracked };
  for (const card of repo.index.pendingCards()) {
    const matched = matchPendingCardVoice(repo, card, video.sha256, enhanced);
    if (matched) return matched;
  }
  return undefined;
}

interface ResolveVoiceOptions {
  readonly accepting: boolean;
  readonly staged: Map<string, Buffer>;
}

function stagePendingVoiceExtract(
  directory: string,
  work: WorkDocument,
  cut: VideoVoice,
  pendingPath: string,
): { asset: AssetRecord; bytes?: Buffer | undefined } {
  const { voice: draft } = cut;
  const bytes = readExtractFile(directory, pendingPath, draft.sha256);
  return prepareVoiceExtract(work, {
    bytes,
    ...(cut.enhanced && { enhanced: true }),
    sha256: draft.sha256,
    durationTicks: narrationPcm(bytes).durationTicks,
  });
}

function findVerifiedArchivedVoice(work: WorkDocument, sha: string): AssetRecord | undefined {
  const asset = work.assets.find((a) => a.sha256 === sha);
  if (asset && (asset.kind !== 'audio' || asset.location.kind !== 'archived'))
    throw new Error('原声归档登记已变化');
  return asset;
}

function assertMatchingVideoAsset(work: WorkDocument, cut: VideoVoice) {
  const video = work.assets.find((a) => a.id === cut.videoId);
  if (video?.kind !== 'video' || video.sha256 !== cut.videoSha256)
    throw new Error('口播视频登记已变化，请重新生成精剪卡');
}

/** 口播和普通视频共用同一套暂存与转正检查。只有接受时才读取待写入的原声。 */
function resolveVideoVoice(
  repo: WorkRepository,
  work: WorkDocument,
  cut: VideoVoice,
  options: ResolveVoiceOptions,
): AssetRecord {
  assertMatchingVideoAsset(work, cut);
  const draft = cut.voice;
  let asset = findVerifiedArchivedVoice(work, draft.sha256);
  if (asset && options.staged.has(asset.id)) return asset;
  const pending = voiceExtractDraftId.test(draft.id) ? pendingAudioPath(draft.id) : undefined;
  if (options.accepting && pending) {
    const prepared = stagePendingVoiceExtract(repo.directory, work, cut, pending);
    asset = prepared.asset;
    if (prepared.bytes) options.staged.set(asset.id, prepared.bytes);
  }
  if (!asset && !pending) throw new Error('原声归档已移除，请重新生成精剪卡');
  const resolved = asset ?? draft;
  // 整片预检期间前卡刚登记的同指纹原声尚未写盘。各自的草稿已经核验，只有原有归档需再读正式文件。
  const needsVerifyArchive =
    options.accepting &&
    !options.staged.has(resolved.id) &&
    repo.work.assets.some((a) => a.id === resolved.id);
  if (needsVerifyArchive) readExtractFile(repo.directory, resolved.location.path, resolved.sha256);
  return resolved;
}

/** 接受时用最新归档登记去重，改写所有同步旁白的素材引用。 */
function prepareTalkingHead(
  repo: WorkRepository,
  work: WorkDocument,
  proposal: EditProposal,
  options: { cut: NonNullable<CardConditions['talkingHead']>; accepting: boolean },
): PreparedAudio {
  const clips = new Set(
    proposal.commands.flatMap((c) => (c.type === 'add_clip' ? [c.clip.id] : [])),
  );
  const staged = new Map<string, Buffer>();
  const draft = options.cut.voice;
  const voice = resolveVideoVoice(repo, work, options.cut, {
    accepting: options.accepting,
    staged,
  });
  const commands = proposal.commands.map((command) => {
    if (command.type === 'set_visual_theme')
      return {
        ...command,
        visualTheme: { ...work.visualTheme, subtitleStyle: command.visualTheme.subtitleStyle },
      };
    if (command.type !== 'add_clip') return command;
    const target = work.tracks.find((track) => track.id === command.trackId);
    const kind = command.clip.takes[0]?.payload.kind === 'narration' ? 'voice' : 'main';
    if (target && target.kind !== kind) throw new Error('口播精剪的目标轨道类型已变化，请重新生成');
    if (voice.id === draft.id) return command;
    const takes = command.clip.takes.map((take) =>
      take.payload.kind === 'narration' && take.payload.assetId === draft.id
        ? { ...take, payload: { ...take.payload, assetId: voice.id } }
        : take,
    );
    return { ...command, clip: { ...command.clip, takes } };
  });
  return {
    work: work.assets.includes(voice) ? work : { ...work, assets: [...work.assets, voice] },
    proposal: { ...proposal, commands },
    clips,
    staged,
  };
}

interface PackageAudioState {
  readonly directory: string;
  readonly assets: AssetRecord[];
  readonly staged: Map<string, Buffer>;
  readonly ids: Map<string, string>;
}

function resolvePackageAudioAsset(
  state: PackageAudioState,
  draftId: string,
  digest: string,
  path: string,
): string {
  const cached = state.ids.get(draftId);
  if (cached) return cached;
  const full = workPath(state.directory, path);
  const stat = lstatSync(full, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024)
    throw new Error('待审音频缺失或无效，请重新生成音频包装');
  const bytes = readFileSync(full);
  if (sha256(bytes) !== digest) throw new Error('待审音频已变化，请重新生成音频包装');
  const existing = state.assets.find((item) => item.sha256 === digest);
  if (existing && existing.kind !== 'audio') throw new Error('音频指纹与其他素材冲突');
  let assetId: string;
  if (existing) {
    assetId = existing.id;
  } else {
    const asset: AssetRecord = {
      id: 'audio-package-' + digest,
      kind: 'audio',
      sha256: digest,
      durationTicks: narrationPcm(bytes).durationTicks,
      ...presetLicense(digest),
      location: { kind: 'archived', path },
    };
    assetId = asset.id;
    state.assets.push(asset);
    state.staged.set(assetId, bytes);
  }
  state.ids.set(draftId, assetId);
  return assetId;
}

// 同一原片可同时用原声和美化版，不同原片也可能共用同一份 WAV。
type VoiceBindings = Map<string, { assetId: string; videoIds: Set<string> }>;

function bindVideoVoiceTake(take: Take, voices: VoiceBindings): Take {
  const { payload } = take;
  if (payload.kind === 'narration' && payload.assetId) {
    const voice = voices.get(payload.assetId);
    return voice ? { ...take, payload: { ...payload, assetId: voice.assetId } } : take;
  }
  if (payload.kind !== 'media' || payload.sourceAudio?.mode !== 'on') return take;
  const voice = voices.get(payload.sourceAudio.assetId);
  if (!voice?.videoIds.has(payload.assetId)) throw new Error('原声与视频不匹配');
  return {
    ...take,
    payload: { ...payload, sourceAudio: { mode: 'on', assetId: voice.assetId } },
  };
}

/** 每个音频包装卡拥有独立暂存文件。投影按最新清单去重并保留原资产的授权状态。 */
export function prepareAudio(
  repo: WorkRepository,
  work: WorkDocument,
  proposal: EditProposal,
  options: { conditions?: CardConditions; accepting?: boolean } = {},
): PreparedAudio {
  const { conditions = {}, accepting = false } = options;
  if (conditions.talkingHead)
    return prepareTalkingHead(repo, work, proposal, { cut: conditions.talkingHead, accepting });
  const clips = new Set<string>();
  const staged = new Map<string, Buffer>();
  if (
    !conditions.videoVoices &&
    ![...cardAudioIds(proposal)].some((id) => audioPackageDraftId.test(id))
  )
    return { work, proposal, clips, staged };
  const assets = [...work.assets];
  // 分镜卡可同时引用多个视频、底乐。先投影原声，再在同一份登记表中处理底乐。
  const voices: VoiceBindings = new Map();
  for (const source of conditions.videoVoices ?? []) {
    const voice = resolveVideoVoice(repo, { ...work, assets }, source, { accepting, staged });
    if (!assets.includes(voice)) assets.push(voice);
    const binding = voices.get(source.voice.id) ?? {
      assetId: voice.id,
      videoIds: new Set<string>(),
    };
    binding.videoIds.add(source.videoId);
    voices.set(source.voice.id, binding);
  }
  const pkgState: PackageAudioState = {
    directory: repo.directory,
    assets,
    staged,
    ids: new Map<string, string>(),
  };
  const commands = proposal.commands.map((command) => {
    if (command.type === 'add_take')
      return { ...command, take: bindVideoVoiceTake(command.take, voices) };
    if (command.type !== 'add_clip') return command;
    const takes = command.clip.takes.map((take) => {
      const { payload } = take;
      if (payload.kind === 'narration' && payload.assetId && voices.has(payload.assetId))
        clips.add(command.clip.id);
      if (payload.kind !== 'media') return bindVideoVoiceTake(take, voices);
      const draftId = payload.assetId;
      const digest = audioPackageDraftId.exec(draftId)?.[1];
      const path = pendingAudioPath(draftId);
      if (!digest || !path) return bindVideoVoiceTake(take, voices);
      clips.add(command.clip.id);
      const assetId = resolvePackageAudioAsset(pkgState, draftId, digest, path);
      return { ...take, payload: { ...take.payload, assetId } };
    });
    return { ...command, clip: { ...command.clip, takes } };
  });
  return {
    work: assets.length !== work.assets.length ? { ...work, assets } : work,
    proposal: { ...proposal, commands },
    clips,
    staged,
  };
}

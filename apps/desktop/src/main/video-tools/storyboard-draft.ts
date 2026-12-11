import { randomUUID } from 'node:crypto';
import {
  BGM_PRESET_CATALOG,
  ClipSchema,
  EditProposalSchema,
  findDirectorPack,
  TICKS_PER_SECOND,
  VideoToolSchemas,
  type ClipPayload,
  type ProposedCommand,
  type TickRange,
} from '@linetest/contracts';
import { compileCustomSceneModule } from '@linetest/scene-runtime';
import { workPath } from '../acp-policy.js';
import { createFileAtomic } from '../atomic-fs.js';
import { availableAudioTrack } from '../audio-track-planning.js';
import { synthesizeBgmPreset } from '../bgm-synth.js';
import { transpileCustomSceneSource } from '../custom-scene-compiler.js';
import { buildSceneTemplate } from '../scene-templates.js';
import { discardUnownedStagingFiles, nextStagingPath, type ToolContext } from './tool-context.js';

/** 按导演风格套件把分镜脚本展开为主画、旁白、转场与可选底乐的单张修改卡。 */
export function proposeStoryboardDraftTool(ctx: ToolContext, input: unknown) {
  const { editor, work } = ctx;
  const p = VideoToolSchemas.propose_storyboard_draft.input.parse(input);
  if (p.supersedesCardId !== undefined) editor.resolveOpenCard(p.supersedesCardId, 'supersede');
  const pack = findDirectorPack(p.packId);
  if (!pack) throw new Error('未知导演风格套件：' + p.packId);

  const resolved = editor.domain.resolve(work);
  const trackPlan = { ...work, tracks: [...work.tracks] };
  const occupied: { clipId: string; trackId: string; range: TickRange }[] = resolved.clips.map(
    ({ clipId, trackId, range }) => ({ clipId, trackId, range }),
  );
  const commands: ProposedCommand[] = [];
  const stagingScenePaths: string[] = [];
  const writtenFullPaths: string[] = [];
  const audioDrafts = new Map<string, Buffer>();
  const createdMainClipIds: string[] = [];
  const createdVoiceClipIds: string[] = [];

  const targetAspect = p.aspectRatio ?? work.aspectRatio;
  if (targetAspect !== work.aspectRatio) {
    commands.push({ type: 'set_aspect_ratio', aspectRatio: targetAspect });
  }
  commands.push({ type: 'set_visual_theme', visualTheme: pack.visualTheme });
  if (p.pronunciationDict?.length) {
    commands.push({ type: 'set_pronunciation_dict', rules: p.pronunciationDict });
  }

  let mainTrack = trackPlan.tracks.find((t) => t.kind === 'main');
  if (!mainTrack) {
    mainTrack = { id: randomUUID(), kind: 'main', title: '主画', clips: [] };
    trackPlan.tracks.push(mainTrack);
    commands.push({
      type: 'add_track',
      track: { id: mainTrack.id, kind: 'main', title: mainTrack.title },
    });
  }
  const needsVoice = p.scenes.some((scene) => Boolean(scene.narration));
  let voiceTrack = needsVoice ? trackPlan.tracks.find((t) => t.kind === 'voice') : undefined;
  if (needsVoice && !voiceTrack) {
    voiceTrack = { id: randomUUID(), kind: 'voice', title: '旁白', clips: [] };
    trackPlan.tracks.push(voiceTrack);
    commands.push({
      type: 'add_track',
      track: { id: voiceTrack.id, kind: 'voice', title: voiceTrack.title },
    });
  }

  const mainEnd = occupied
    .filter((clip) => clip.trackId === mainTrack.id)
    .reduce((end, clip) => Math.max(end, clip.range.endTick), 0);
  const voiceEnd = voiceTrack
    ? occupied
        .filter((clip) => clip.trackId === voiceTrack.id)
        .reduce((end, clip) => Math.max(end, clip.range.endTick), 0)
    : 0;
  const baseStartTick = Math.max(mainEnd, voiceEnd);
  let cursor = baseStartTick;
  let prevMainClipId: string | undefined;
  let prevDurationTicks = 0;

  try {
    for (const scene of p.scenes) {
      let durationTicks: number;
      if (scene.durationSec !== undefined) {
        durationTicks = Math.round(scene.durationSec * TICKS_PER_SECOND);
      } else if (scene.narration) {
        const readableChars = scene.narration.replace(/\*\*|\s+/g, '').length;
        const estSec = Math.max(
          2.5,
          Math.min(14, (readableChars / pack.pacing.silentReadingCpm) * 60 + 0.6),
        );
        durationTicks = Math.round(estSec * TICKS_PER_SECOND);
      } else if (scene.visual.kind === 'template') {
        durationTicks = buildSceneTemplate(scene.visual.templateId).meta.durationTicks;
      } else {
        durationTicks = Math.round(pack.pacing.beatSeconds * TICKS_PER_SECOND);
      }

      const range: TickRange = { startTick: cursor, endTick: cursor + durationTicks };
      const mainClipId = randomUUID();
      let payload: ClipPayload;
      let takeLabel = scene.title;

      if (scene.visual.kind === 'template') {
        const { meta, code, defaultProps } = buildSceneTemplate(
          scene.visual.templateId,
          scene.visual.props,
        );
        const stagingPath = nextStagingPath(editor, `${meta.id}-${randomUUID().slice(0, 8)}.ts`);
        const transpiled = transpileCustomSceneSource(code, stagingPath, meta.runtime);
        compileCustomSceneModule(transpiled, meta.runtime);
        const fullPath = workPath(editor.repo.directory, stagingPath);
        createFileAtomic(fullPath, code);
        writtenFullPaths.push(fullPath);
        stagingScenePaths.push(stagingPath);
        takeLabel = meta.label;
        payload = {
          kind: 'custom_scene',
          path: stagingPath,
          runtime: meta.runtime,
          templateId: meta.id,
          props: defaultProps,
        };
      } else {
        payload = scene.visual.scene;
      }

      commands.push({
        type: 'add_clip',
        trackId: mainTrack.id,
        clip: ClipSchema.parse({
          id: mainClipId,
          title: scene.title,
          activeTakeId: 'original',
          range,
          takes: [{ id: 'original', label: takeLabel, payload }],
        }),
      });
      createdMainClipIds.push(mainClipId);
      occupied.push({ clipId: mainClipId, trackId: mainTrack.id, range });

      if (scene.narration && voiceTrack) {
        const voiceClipId = randomUUID();
        commands.push({
          type: 'add_clip',
          trackId: voiceTrack.id,
          clip: ClipSchema.parse({
            id: voiceClipId,
            title: scene.title,
            activeTakeId: 'original',
            range,
            takes: [
              {
                id: 'original',
                label: '初稿台词',
                payload: {
                  kind: 'narration',
                  text: scene.narration,
                  words: [],
                  ...(scene.secondaryNarration ? { secondaryText: scene.secondaryNarration } : {}),
                },
              },
            ],
          }),
        });
        createdVoiceClipIds.push(voiceClipId);
        occupied.push({ clipId: voiceClipId, trackId: voiceTrack.id, range });
      }

      if (
        prevMainClipId &&
        pack.preferredTransition.type !== 'cut' &&
        pack.preferredTransition.durationTicks > 0
      ) {
        const maxSafeDur = Math.floor(Math.min(prevDurationTicks, durationTicks) / 3);
        const transitionDuration = Math.min(pack.preferredTransition.durationTicks, maxSafeDur);
        if (transitionDuration >= 6000) {
          commands.push({
            type: 'add_transition',
            transition: {
              id: randomUUID(),
              fromClipId: prevMainClipId,
              toClipId: mainClipId,
              kind: pack.preferredTransition.type,
              durationTicks: transitionDuration,
            },
          });
        }
      }

      prevMainClipId = mainClipId;
      prevDurationTicks = durationTicks;
      cursor += durationTicks;
    }

    if (p.includeBgm && cursor > baseStartTick) {
      const bgm = synthesizeBgmPreset(pack.audioPackage.bgmPresetId);
      const bgmRange: TickRange = { startTick: baseStartTick, endTick: cursor };
      const bgmLabel =
        BGM_PRESET_CATALOG.find(({ id }) => id === pack.audioPackage.bgmPresetId)?.label ?? '底乐';
      let audioTrack = availableAudioTrack(trackPlan, occupied, 'audio', bgmRange);
      if (!audioTrack) {
        audioTrack = { id: randomUUID(), kind: 'audio', title: bgmLabel, clips: [] };
        trackPlan.tracks.push(audioTrack);
        commands.push({
          type: 'add_track',
          track: { id: audioTrack.id, kind: 'audio', title: audioTrack.title },
        });
      }
      const draftAssetId = `audio-package-draft-${randomUUID()}-${bgm.sha256}`;
      audioDrafts.set(draftAssetId, bgm.wav);
      const bgmDuration = bgmRange.endTick - bgmRange.startTick;
      const fadeIn = Math.min(30_000, Math.floor(bgmDuration / 4));
      const fadeOut = Math.min(45_000, Math.floor(bgmDuration / 3));
      commands.push({
        type: 'add_clip',
        trackId: audioTrack.id,
        clip: ClipSchema.parse({
          id: randomUUID(),
          title: bgmLabel,
          activeTakeId: 'original',
          range: bgmRange,
          takes: [
            {
              id: 'original',
              label: bgmLabel,
              payload: {
                kind: 'media',
                assetId: draftAssetId,
                stream: 'audio',
                playback: { mode: 'play', speed: 1, reverse: false, loop: true },
              },
            },
          ],
          effects: [
            {
              id: randomUUID(),
              kind: 'gain',
              range: { startTick: 0, endTick: bgmDuration },
              gainDb: pack.audioPackage.bgmGainDb,
              ...(fadeIn > 0 ? { fadeInTicks: fadeIn } : {}),
              ...(fadeOut > 0 ? { fadeOutTicks: fadeOut } : {}),
            },
          ],
        }),
      });
      commands.push({
        type: 'set_audio_mix',
        audioMix: {
          duckingEnabled: pack.audioPackage.duckingEnabled,
          duckingGainDb: pack.audioPackage.duckingGainDb,
        },
      });
    }

    const card = editor.propose(
      EditProposalSchema.parse({ summary: p.summary, commands, stagingScenePaths }),
      {
        ...(audioDrafts.size ? { audioDrafts } : {}),
        supersedesCardId: p.supersedesCardId,
      },
    );
    return VideoToolSchemas.propose_storyboard_draft.output.parse({
      packId: p.packId,
      card,
      createdMainClipIds,
      createdVoiceClipIds,
      totalDurationTicks: cursor,
      stagingScenePaths,
    });
  } catch (error) {
    discardUnownedStagingFiles(editor, stagingScenePaths, writtenFullPaths);
    throw error;
  }
}

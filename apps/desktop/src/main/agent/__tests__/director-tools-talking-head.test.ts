import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  linkSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { AutoEditBranches, SceneBranches, type WorkCommand } from '@linetest/contracts';
import { exportWorkToMp4 } from '../../domains/export/media-exporter.js';
import { SpeechRecognitionService } from '../../domains/speech/recognition/speech-recognition.js';
import * as voiceExtract from '../../domains/speech/recognition/voice-extract.js';
import {
  analysisGate,
  expectReaped,
  fakeAnalysisBinary,
  makeAnalysisVideo,
  testFfmpeg,
} from '../../__tests__/fixtures/asset-analysis-fixtures.js';
import { add, clip, openWork, primitive } from './director-tools-harness.js';

it.skipIf(!testFfmpeg)(
  '口播精剪经工具桥暂存、试看、回收、归档并导出声画同步的成片，词锚跟随采用旁白',
  async () => {
    assert(testFfmpeg);
    const ffmpeg = testFfmpeg;
    const f = await openWork();
    const path = join(f.root, 'talk.mov');
    // 镜头在 1 秒处由黑转白，人声用三种频率标识，既能探测切点也能识别误播的原片时间。
    execFileSync(ffmpeg, [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=black:s=96x64:r=30:d=1',
      '-f',
      'lavfi',
      '-i',
      'color=white:s=96x64:r=30:d=1',
      '-f',
      'lavfi',
      '-i',
      "aevalsrc='0.2*sin(2*PI*t*if(lt(t,0.4),440,if(lt(t,1.4),880,1320)))':s=48000:d=2",
      '-filter_complex',
      '[0:v][1:v]concat=n=2:v=1:a=0[v]',
      '-map',
      '[v]',
      '-map',
      '2:a',
      '-c:v',
      'mpeg4',
      '-c:a',
      'pcm_s16le',
      path,
    ]);
    const words = [
      { text: '开始', startTick: 0, endTick: 24000 },
      { text: '结束', startTick: 84000, endTick: 120000 },
    ];
    const transcribe = vi
      .spyOn(SpeechRecognitionService.prototype, 'transcribe')
      .mockResolvedValue({
        protocol: 'linetest-asr/1',
        segments: [{ text: '开始结束', startTick: 0, endTick: 120000, words }],
      });
    try {
      await f.host.dispatch({ type: 'import_asset', filePath: path });
      const video = f.work().assets[0];
      assert(video);
      const propose = async (supersedesCardId?: string) =>
        AutoEditBranches.talking_head_cut.output.parse(
          await f.call('propose_auto_edit', {
            kind: 'talking_head_cut',
            summary: '剪口播',
            assetId: video.id,
            keepPauseSeconds: 0.1,
            supersedesCardId,
          }),
        );
      await expect(propose()).rejects.toThrow('转写');
      await f.host.dispatch({
        type: 'save_speech_recognition',
        config: {
          driver: 'mcp',
          command: 'fixture',
          args: '',
          language: 'zh',
          toolName: 'transcribe_audio',
        },
      });
      await vi.waitFor(
        () => expect(f.host.getSnapshot().assetAnalysis[video.id]?.transcriptStatus).toBe('done'),
        { timeout: 10000 },
      );
      const before = f.manifest();
      const files = () => readdirSync(join(f.directory, 'assets'), { recursive: true }).sort();
      const originalFiles = files();
      const pending = join(f.directory, '.linetest/pending-audio');
      const draftOf = (result: Awaited<ReturnType<typeof propose>>) => {
        const added = result.card.commands.find(
          (c) => c.type === 'add_clip' && c.trackId === 'voice',
        );
        assert(added?.type === 'add_clip');
        const voice = added.clip.takes[0]?.payload;
        assert(voice?.kind === 'narration' && voice.assetId);
        return voice.assetId;
      };
      const a = await propose();
      const aId = draftOf(a);
      expect(a).toMatchObject({
        keptSegmentCount: 2,
        removedPauseCount: 1,
        punchInCount: 0,
        originalDurationTicks: 120000,
        editedDurationTicks: 66000,
        savedDurationTicks: 54000,
        wordLevelAvailable: true,
      });
      expect(aId).toMatch(/^voice-extract-draft-/);
      expect(f.manifest()).toBe(before);
      expect(files()).toEqual(originalFiles);
      await expect(f.host.readAsset(aId)).rejects.toThrow();
      const b = await propose();
      const bId = draftOf(b);
      await f.review(a.card.cardId, 'preview');
      const wav = await f.host.readAsset(aId);
      expect(wav.mimeType).toBe('audio/wav');
      expect(Buffer.from(wav.bytes).equals(readFileSync(join(pending, aId + '.wav')))).toBe(true);
      await expect(f.host.readAsset(bId)).rejects.toThrow();
      await f.review(b.card.cardId, 'reject');
      expect(readdirSync(pending)).toEqual([aId + '.wav']);
      const c = await propose(a.card.cardId);
      expect(readdirSync(pending)).toEqual([draftOf(c) + '.wav']);
      await f.call('withdraw_change_card', { cardId: c.card.cardId, reason: '重新选句' });
      expect(readdirSync(pending)).toEqual([]);
      expect(f.manifest()).toBe(before);
      expect(files()).toEqual(originalFiles);

      const previousConversation = f.host.getSnapshot().session.activeConversationId;
      assert(previousConversation);
      await propose();
      await f.newConversation();
      await f.host.dispatch({ type: 'delete_conversation', conversationId: previousConversation });
      expect(readdirSync(pending)).toEqual([]);
      expect(f.manifest()).toBe(before);

      const d = await propose();
      const draft = draftOf(d);
      const draftPath = join(pending, draft + '.wav');
      await f.review(d.card.cardId, 'preview');
      linkSync(draftPath, draftPath + '.link');
      await expect(f.host.readAsset(draft)).rejects.toThrow('单链接');
      await expect(f.review(d.card.cardId, 'accept')).rejects.toThrow('单链接');
      rmSync(draftPath + '.link');
      truncateSync(draftPath, 512 * 1024 * 1024 + 1);
      await expect(f.host.readAsset(draft)).rejects.toThrow('大小上限');
      await expect(f.review(d.card.cardId, 'accept')).rejects.toThrow('大小上限');
      writeFileSync(draftPath, '损坏');
      await expect(f.review(d.card.cardId, 'accept')).rejects.toThrow('指纹');
      expect(f.manifest()).toBe(before);
      writeFileSync(draftPath, wav.bytes);
      await f.review(d.card.cardId, 'accept');
      const accepted = f.work();
      const archived = accepted.assets.find((item) => item.kind === 'audio');
      assert(archived);
      expect(archived.location.path).toBe(
        'assets/voice-extract-' + archived.sha256.slice(0, 12) + '.wav',
      );
      expect(archived.licenseStatus).toBe('owned');
      expect(accepted.assets.find((item) => item.id === video.id)?.licenseStatus).toBe(
        'unconfirmed',
      );
      const reviewed = f.host
        .getSnapshot()
        .session.messages.flatMap((m) => m.items)
        .find((i) => i.kind === 'modification' && i.card.cardId === d.card.cardId);
      assert(reviewed?.kind === 'modification');
      expect(reviewed.card.status).toBe('accepted');
      expect(JSON.stringify(reviewed.card.commands)).not.toContain(draft);
      expect(readFileSync(join(f.directory, archived.location.path))).toEqual(
        Buffer.from(wav.bytes),
      );
      expect(readdirSync(pending)).toEqual([]);
      const voice = accepted.tracks.find((t) => t.kind === 'voice');
      expect(voice?.clips.map((item) => item.takes[0]?.payload)).toMatchObject([
        { assetId: archived.id, sourceRange: { startTick: 0, endTick: 27000 } },
        { assetId: archived.id, sourceRange: { startTick: 81000, endTick: 120000 } },
      ]);
      await f.host.dispatch({ type: 'undo' });
      expect(f.manifest()).toBe(before);
      await f.host.dispatch({ type: 'redo' });
      expect(f.work()).toEqual(accepted);
      const reused = await propose();
      const newer = await propose();
      await f.review(newer.card.cardId, 'accept');
      await expect(f.review(reused.card.cardId, 'accept')).rejects.toThrow('已被占用');
      await f.host.dispatch({ type: 'undo' });
      expect(draftOf(reused)).toBe(archived.id);
      expect(readdirSync(pending)).toEqual([]);
      await f.review(reused.card.cardId, 'reject');

      const out = await exportWorkToMp4(
        accepted,
        f.directory,
        {
          aspectRatio: '16:9',
          widthPx: 96,
          heightPx: 64,
          fps: { numerator: 30, denominator: 1 },
          format: 'mp4',
        },
        {
          outputPath: join(f.root, 'cut.mp4'),
          signal: new AbortController().signal,
          progress: () => {},
          ffmpegPath: ffmpeg,
          rasterizer: () => ({
            // 仅替换 Electron 的 HTML 光栅化，保留生产解码器按 sourceRange 取得的真实视频帧。
            async capture(html) {
              const image = /data:image\/png;base64,([A-Za-z0-9+/=]+)/u.exec(html)?.[1];
              assert(image);
              return Buffer.from(image, 'base64');
            },
            dispose() {},
          }),
        },
      );
      // 容器与声画流的播放时长都应用 MP4 编辑列表，AAC 尾包填充样本不计入成片时长。
      const probe = join(dirname(ffmpeg), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
      const durations = execFileSync(
        probe,
        [
          '-v',
          'error',
          '-show_entries',
          'stream=duration:format=duration',
          '-of',
          'default=nw=1:nk=1',
          out,
        ],
        { encoding: 'utf8' },
      )
        .trim()
        .split(/\s+/u);
      expect(durations.map((s) => Math.round(Number(s) * 60000))).toEqual(
        Array(3).fill(d.editedDurationTicks),
      );
      const decode = (args: string[]) =>
        execFileSync(ffmpeg, ['-v', 'error', '-i', out, ...args, '-']);
      const frames = decode([
        '-map',
        '0:v:0',
        '-vf',
        'scale=1:1',
        '-pix_fmt',
        'gray',
        '-f',
        'rawvideo',
      ]);
      expect(frames.length * 2000).toBe(d.editedDurationTicks);
      expect(frames[10]).toBeLessThan(24);
      expect(frames[18]).toBeGreaterThan(230);
      const pcm = decode(['-map', '0:a:0', '-ac', '1', '-ar', '48000', '-f', 's16le']);
      function frequency(seconds: number) {
        let crossings = 0;
        for (let i = Math.round(seconds * 48000); i < Math.round(seconds * 48000) + 4800; i++) {
          if (pcm.readInt16LE(i * 2) <= 0 && pcm.readInt16LE(i * 2 + 2) > 0) crossings++;
        }
        return crossings * 10;
      }
      expect(Math.abs(frequency(0.1) - 440)).toBeLessThan(20);
      expect(Math.abs(frequency(0.7) - 1320)).toBeLessThan(20);
      const target = voice?.clips[1];
      const payload = target?.takes[0]?.payload;
      assert(target && payload?.kind === 'narration' && payload.words[0]);
      const anchor = { targetClipId: target.id, cueId: payload.words[0].id, offsetTicks: 60 };
      const template = {
        summary: '词上插入模板',
        templateId: 'canvas_blueprint_orbit',
        trackId: 'overlay',
        durationTicks: 3000,
        anchor,
      };
      await expect(
        f.call('propose_scene', {
          kind: 'template',
          ...template,
          anchor: { ...anchor, cueId: 'missing' },
        }),
      ).rejects.toThrow('旁白词不存在');
      await expect(
        f.call('propose_scene', {
          kind: 'template',
          ...template,
          anchor: { ...anchor, offsetTicks: -120000 },
        }),
      ).rejects.toThrow('起点');
      const occupied = SceneBranches.template.output.parse(
        await f.call('propose_scene', { kind: 'template', ...template, startTick: 0 }),
      );
      await f.command(
        add(
          'overlay',
          clip(
            'locked-overlay',
            { kind: 'primitive_scene', objects: [], actions: [] },
            30000,
            34000,
            { locks: { locked: true, elementIds: [] } },
          ),
        ),
      );
      await expect(f.review(occupied.card.cardId, 'accept')).rejects.toThrow('定稿');
      await f.review(occupied.card.cardId, 'reject');
      await f.host.dispatch({ type: 'undo' });
      const overlay = SceneBranches.template.output.parse(
        await f.call('propose_scene', { kind: 'template', ...template }),
      );
      await f.review(overlay.card.cardId, 'accept');
      expect(f.work().tracks.find((t) => t.kind === 'overlay')?.clips[0]).toMatchObject({
        anchor,
        range: { startTick: 30060, endTick: 33060 },
      });
    } finally {
      transcribe.mockRestore();
    }
  },
  60000,
);

it.skipIf(!testFfmpeg)(
  '导演原位精剪在接受时一次替换与收拢；重开后复核源候选、后续片段与基线',
  async () => {
    const f = await openWork();
    const asr = vi.spyOn(SpeechRecognitionService.prototype, 'transcribe').mockResolvedValue({
      protocol: 'linetest-asr/1',
      segments: [{ text: '开场', startTick: 12000, endTick: 42000, words: [] }],
    });
    try {
      const path = join(f.root, 'replace.mp4');
      makeAnalysisVideo(path);
      await f.host.dispatch({
        type: 'save_speech_recognition',
        config: {
          driver: 'mcp',
          command: 'fixture',
          args: '',
          language: 'zh',
          toolName: 'transcribe_audio',
        },
      });
      await f.host.dispatch({ type: 'import_asset', filePath: path });
      const video = f.work().assets[0];
      assert(video);
      await vi.waitFor(
        () => expect(f.host.getSnapshot().assetAnalysis[video.id]?.transcriptStatus).toBe('done'),
        { timeout: 10000 },
      );
      const payload = { kind: 'media', stream: 'visual', assetId: video.id };
      await f.command([
        add('main', clip('original', payload, 10000, 130000)),
        add('main', clip('next', primitive, 130000, 170000)),
        add('overlay', clip('later', primitive, 140000, 180000)),
        {
          type: 'add_take',
          clipId: 'original',
          take: {
            id: 'other',
            label: '备用',
            payload: { kind: 'media', assetId: video.id, stream: 'visual' },
          },
        },
      ]);
      const before = f.manifest();
      const propose = async (replaceClipId?: string) =>
        AutoEditBranches.talking_head_cut.output.parse(
          await f.call('propose_auto_edit', {
            kind: 'talking_head_cut',
            summary: '口播精剪',
            assetId: video.id,
            replaceClipId,
          }),
        );
      const good = await propose('original');
      expect(good).toMatchObject({
        card: { status: 'pending' },
        replacedClipIds: ['original'],
        shiftedClipCount: 2,
        shiftDeltaTicks: -90000,
      });
      expect(f.manifest()).toBe(before);
      const stale = '原片或后续片段已变更，请重新生成精剪卡';
      for (const edit of [
        { type: 'switch_take', clipId: 'original', takeId: 'other' },
        { type: 'move_clip', clipId: 'next', trackId: 'main', startTick: 190000 },
        { type: 'lock_clip', clipId: 'later', elementId: 'note' },
        add('cue', clip('added', primitive, 170000, 180000)),
        {
          type: 'add_annotation',
          annotation: { id: 'added-note', atTick: 160000, text: '核对', status: 'open' },
        },
      ] satisfies WorkCommand[]) {
        await f.command(edit);
        const changed = f.manifest();
        await expect(f.review(good.card.cardId, 'preview')).rejects.toThrow(stale);
        await expect(f.review(good.card.cardId, 'accept')).rejects.toThrow(stale);
        expect(f.manifest()).toBe(changed);
        await f.host.dispatch({ type: 'undo' });
      }

      const append = await propose();
      expect(append).not.toHaveProperty('replacedClipIds');
      const badHash = await propose('original');
      const noConditions = await propose('original');
      await f.host.dispatch({ type: 'close_work' });
      // 旧追加卡没有替换指纹；分别模拟新卡指纹损坏及整行条件丢失。
      const db = new DatabaseSync(join(f.directory, '.linetest/index.sqlite'));
      try {
        expect(
          db
            .prepare(
              "SELECT json_type(entry,'$.talkingHead.replacementHash') AS value FROM card_conditions WHERE card_id=?",
            )
            .get(append.card.cardId)?.value,
        ).toBeNull();
        db.prepare(
          "UPDATE card_conditions SET entry=json_set(entry,'$.talkingHead.replacementHash','bad') WHERE card_id=?",
        ).run(badHash.card.cardId);
        db.prepare('DELETE FROM card_conditions WHERE card_id=?').run(noConditions.card.cardId);
      } finally {
        db.close();
      }
      await f.host.dispatch({ type: 'open_work', directory: f.directory });
      await f.review(append.card.cardId, 'preview');
      await f.host.dispatch({
        type: 'review_card',
        cardId: append.card.cardId,
        action: 'end_preview',
      });
      for (const card of [badHash, noConditions]) {
        await expect(f.review(card.card.cardId, 'preview')).rejects.toThrow(stale);
        await expect(f.review(card.card.cardId, 'accept')).rejects.toThrow(stale);
      }
      await f.review(good.card.cardId, 'preview');
      expect(f.manifest()).toBe(before);
      await f.review(good.card.cardId, 'accept');
      const clips = f.work().tracks.flatMap((t) => t.clips);
      expect(clips.some((c) => c.id === 'original')).toBe(false);
      const find = (id?: string) => clips.find((c) => c.id === id)?.range;
      expect(find(good.createdMainClipIds[0])).toEqual({ startTick: 10000, endTick: 40000 });
      expect(find(good.createdVoiceClipIds[0])).toEqual(find(good.createdMainClipIds[0]));
      expect(find('next')?.startTick).toBe(40000);
      expect(find('later')?.startTick).toBe(50000);
      await f.host.dispatch({ type: 'undo' });
      expect(f.manifest()).toBe(before);
    } finally {
      asr.mockRestore();
    }
  },
  60000,
);

it.skipIf(!testFfmpeg || process.platform === 'win32')(
  '口播抽取期间作品变更使提案失效，导演断线回收后台 FFmpeg',
  async () => {
    const f = await openWork();
    const asr = vi.spyOn(SpeechRecognitionService.prototype, 'transcribe').mockResolvedValue({
      protocol: 'linetest-asr/1',
      segments: [{ text: '第一句', startTick: 0, endTick: 12000, words: [] }],
    });
    const realExtract = voiceExtract.extractVideoVoice;
    const extracted = analysisGate();
    const resume = analysisGate();
    const spy = vi
      .spyOn(voiceExtract, 'extractVideoVoice')
      .mockImplementationOnce(async (...args) => {
        const audio = await realExtract(...args);
        extracted.resolve();
        await resume.promise;
        return audio;
      });
    try {
      const path = join(f.root, 'talk.mp4');
      makeAnalysisVideo(path);
      await f.host.dispatch({
        type: 'save_speech_recognition',
        config: {
          driver: 'mcp',
          command: 'fixture',
          args: '',
          language: 'zh',
          toolName: 'transcribe_audio',
        },
      });
      await f.host.dispatch({ type: 'import_asset', filePath: path });
      const video = f.work().assets[0];
      assert(video);
      await vi.waitFor(
        () => expect(f.host.getSnapshot().assetAnalysis[video.id]?.transcriptStatus).toBe('done'),
        { timeout: 10000 },
      );
      const propose = () =>
        f.call('propose_auto_edit', {
          kind: 'talking_head_cut',
          summary: '精剪',
          assetId: video.id,
        });
      const stale = expect(propose()).rejects.toThrow('作品已变化');
      await extracted.promise;
      await f.command({ type: 'set_aspect_ratio', aspectRatio: '9:16' });
      resume.resolve();
      await stale;
      const fake = fakeAnalysisBinary(f.root, 'hold');
      await f.host.dispatch({ type: 'set_ffmpeg_path', path: fake.command });
      const interrupted = propose().catch(() => undefined);
      const pid = await fake.pid();
      f.disconnect();
      await expectReaped(pid);
      await interrupted;
      expect(f.work().assets).toHaveLength(1);
      expect(existsSync(join(f.directory, '.linetest/pending-audio'))).toBe(false);
    } finally {
      resume.resolve();
      spy.mockRestore();
      asr.mockRestore();
    }
  },
  30000,
);

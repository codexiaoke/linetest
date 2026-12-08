import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WORK_VISUAL_THEME_PRESETS, type CourseStyleTemplate } from '@linetest/contracts';
import { expect, it, vi } from 'vitest';
import { AppConfigStore } from '../config-store.js';
import {
  LOCAL_MEDIA_LIBRARY_PLUGIN_ID,
  OPENAI_IMAGE_GEN_PLUGIN_ID,
  OPENAI_SPEECH_PLUGIN_ID,
} from '../plugin-host.js';
import { WorkRepository } from '../work-repository.js';
import { WorkbenchHostController } from '../workbench-controller.js';
import { narrationPcm } from '../wav.js';
import { currentWork, tone, voiceClip, withMediaWork } from './media-fixtures.js';

const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');

function cards(host: WorkbenchHostController) {
  return host
    .getSnapshot()
    .session.messages.flatMap((message) =>
      message.items.flatMap((item) => (item.kind === 'modification' ? [item.card] : [])),
    );
}

it('通过工作台管理课程、扫描两集出处、跳转刻度及保存和应用模板', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-wave3-course-')));
  const directory = join(root, 'course');
  mkdirSync(directory);
  const config = new AppConfigStore(join(root, 'config'));
  const chooseCourseDirectory = vi.fn(async () => directory);
  const host = new WorkbenchHostController({ config, chooseCourseDirectory });
  const theme = WORK_VISUAL_THEME_PRESETS[1].theme;
  const styleTemplate = {
    aspectRatio: '9:16',
    fps: { numerator: 24, denominator: 1 },
    visualTheme: theme,
    voiceId: 'course-voice',
  } satisfies CourseStyleTemplate;
  try {
    await host.dispatch({ type: 'create_course', title: '缓存原理', styleTemplate });
    expect(chooseCourseDirectory).toHaveBeenCalledWith('create_course');
    expect(host.getSnapshot().view.status).toBe('empty');
    expect(config.read().recentCourses[0]?.path).toBe(directory);
    const source = join(root, 'example.ts');
    writeFileSync(source, 'export const max = 2;\n');
    for (const title of ['缓存基础', '缓存更新']) {
      await host.dispatch({ type: 'create_course_episode', title });
      const episode = host.getSnapshot().course?.course.episodes.at(-1);
      if (!episode) throw new Error('课节未登记');
      await host.dispatch({ type: 'open_course_episode', episodeId: episode.id });
      expect(host.getSnapshot().course?.activeEpisodeId).toBe(episode.id);
      expect(currentWork(host)).toMatchObject({
        aspectRatio: '9:16',
        fps: styleTemplate.fps,
        visualTheme: theme,
      });
      const clip = voiceClip('explanation', title, 78_000);
      clip.provenance = [
        {
          id: 'shared-example',
          source: { kind: 'code', file: source, startLine: 1, endLine: 1 },
          contentSha256: digest(readFileSync(source)),
          licenseStatus: 'owned',
        },
      ];
      await host.dispatch({
        type: 'command',
        command: { type: 'add_clip', trackId: 'voice', clip },
      });
    }
    await host.dispatch({ type: 'scan_course_provenance' });
    expect(host.getSnapshot().course?.staleHits).toEqual([]);
    writeFileSync(source, 'export const max = 4;\n');
    await host.dispatch({ type: 'scan_course_provenance' });
    const course = host.getSnapshot().course;
    expect(course?.staleHits.map(({ episodeTitle }) => episodeTitle)).toEqual([
      '缓存基础',
      '缓存更新',
    ]);
    expect(course?.lastScannedAt).toEqual(expect.any(String));
    const [first, second] = course?.course.episodes ?? [];
    if (!first || !second) throw new Error('缺少课节');
    const openHit = { type: 'open_course_episode', episodeId: first.id, seekToTick: 78_000 };
    await host.dispatch(openHit);
    const seek = host.getSnapshot();
    expect(seek).toMatchObject({
      course: { activeEpisodeId: first.id },
      pendingSeekTick: 78_000,
      pendingSeekId: expect.any(String),
    });
    await host.dispatch(openHit);
    expect(host.getSnapshot().pendingSeekId).not.toBe(seek.pendingSeekId);
    await host.dispatch({
      type: 'command',
      command: { type: 'set_aspect_ratio', aspectRatio: '16:9' },
    });
    await host.dispatch({ type: 'save_course_style_template' });
    expect(host.getSnapshot().course?.course.styleTemplate).toEqual({
      ...styleTemplate,
      aspectRatio: '16:9',
    });
    await host.dispatch({ type: 'apply_course_style', episodeId: second.id });
    const secondDirectory = join(directory, second.relativeDir);
    const saved = WorkRepository.open(secondDirectory);
    try {
      expect(saved.work.aspectRatio).toBe('16:9');
    } finally {
      saved.close();
    }
    await host.dispatch({ type: 'open_course_episode', episodeId: second.id });
    expect(host.getSnapshot().pendingSeekTick).toBeUndefined();
    await host.dispatch({
      type: 'command',
      command: { type: 'set_aspect_ratio', aspectRatio: '9:16' },
    });
    await host.dispatch({ type: 'apply_course_style' });
    expect(currentWork(host).aspectRatio).toBe('16:9');
    await host.dispatch({ type: 'undo' });
    expect(currentWork(host).aspectRatio).toBe('9:16');
    await host.dispatch({ type: 'close_course' });
    expect(host.getSnapshot()).toMatchObject({ course: null, view: { status: 'empty' } });
    WorkRepository.open(secondDirectory).close();
    await host.dispatch({ type: 'open_course' });
    expect(chooseCourseDirectory).toHaveBeenLastCalledWith('open_course');
    expect(host.getSnapshot().course?.staleHits).toHaveLength(2);
    await host.dispatch({ type: 'remove_recent_course', path: directory });
    expect(config.read().recentCourses).toEqual([]);
    expect(host.getSnapshot().recentCourses).toEqual([]);
  } finally {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('静音排时可撤销，竖屏提示随作品清理，双语字幕及 FFmpeg 导出配置走正式请求', async () => {
  type HostOptions = NonNullable<ConstructorParameters<typeof WorkbenchHostController>[0]>;
  const exportWork = vi
    .fn<NonNullable<HostOptions['exportWork']>>()
    .mockResolvedValue('/synthetic/output.mp4');
  await withMediaWork(
    async (host, directory, root) => {
      const clip = voiceClip('read-silently', '第一句。', 0);
      const payload = clip.takes[0]?.payload;
      if (payload?.kind !== 'narration') throw new Error('缺少测试字幕');
      payload.secondaryText = 'Read the first sentence.';
      await host.dispatch({
        type: 'command',
        command: { type: 'add_clip', trackId: 'voice', clip },
      });
      const range = () => currentWork(host).tracks.find((t) => t.kind === 'voice')?.clips[0]?.range;
      await host.dispatch({ type: 'apply_silent_pacing', cpm: 360 });
      expect(range()?.endTick).toBeLessThan(clip.range.endTick);
      await host.dispatch({ type: 'undo' });
      expect(range()).toEqual(clip.range);
      await host.dispatch({
        type: 'command',
        command: { type: 'lock_clip', clipId: clip.id },
      });
      await host.dispatch({ type: 'auto_reflow_portrait', clipIds: [clip.id] });
      expect(host.getSnapshot().portraitWarnings).toMatchObject([
        { clipId: clip.id, reason: 'manual_check' },
      ]);

      const outputPath = join(root, 'bilingual.srt');
      await host.dispatch({ type: 'export_subtitles', format: 'srt', outputPath, bilingual: true });
      expect(readFileSync(outputPath, 'utf8')).toContain('第一句。\nRead the first sentence.');

      const ffmpegPath = join(root, 'ffmpeg');
      await host.dispatch({ type: 'set_ffmpeg_path', path: ffmpegPath });
      expect(host.getSnapshot().ffmpegPath).toBe(ffmpegPath);
      const config = new AppConfigStore(join(root, 'config'));
      expect(config.read().ffmpegPath).toBe(ffmpegPath);
      await host.dispatch({ type: 'start_export' });
      expect(exportWork.mock.calls[0]?.[6]).toEqual({ ffmpegPath });
      await host.dispatch({ type: 'set_ffmpeg_path', path: null });
      expect(host.getSnapshot().ffmpegPath).toBeNull();
      expect(config.read().ffmpegPath).toBeUndefined();
      await host.dispatch({ type: 'start_export' });
      expect(exportWork.mock.calls[1]?.[6]).toEqual({ ffmpegPath: null });
      await host.dispatch({ type: 'close_work' });
      expect(host.getSnapshot().portraitWarnings).toEqual([]);
      await host.dispatch({ type: 'open_work', directory });
      expect(host.getSnapshot().portraitWarnings).toEqual([]);
    },
    { exportWork },
  );
});

it('导入视频后使用设置里的 FFmpeg 尝试生成代理，许可证不合规时素材仍成功入库', async () => {
  await withMediaWork(async (host, _directory, root) => {
    const ffmpegPath = join(root, 'ffmpeg');
    const marker = join(root, 'called');
    writeFileSync(
      ffmpegPath,
      '#!/bin/sh\nprintf "%s\\n" "$*" >> "${0%/*}/called"\nprintf "ffmpeg version test\\nconfiguration: --enable-gpl\\n"\n',
      { mode: 0o700 },
    );
    const filePath = join(root, 'synthetic.mp4');
    writeFileSync(filePath, 'synthetic media bytes');
    await host.dispatch({ type: 'set_ffmpeg_path', path: ffmpegPath });
    await host.dispatch({ type: 'import_asset', filePath });
    expect(currentWork(host).assets).toMatchObject([
      { kind: 'video', location: { path: filePath } },
    ]);
    await vi.waitFor(() => expect(existsSync(marker)).toBe(true), { timeout: 3_000 });
    expect(readFileSync(marker, 'utf8')).toBe('-version\n');
  });
});

it('ASR 经语音插件更新词表，原录音留在原位，去静音 WAV 入库等待审阅', async () => {
  const pluginFetch = vi.fn<typeof fetch>().mockImplementation(async () =>
    Response.json({
      words: [
        { word: '你好', start: 0.45, end: 0.6 },
        { word: '世界', start: 1.6, end: 2 },
      ],
    }),
  );
  await withMediaWork(
    async (host, directory) => {
      await host.dispatch({
        type: 'configure_plugin',
        pluginId: OPENAI_SPEECH_PLUGIN_ID,
        enabled: true,
        settings: { baseUrl: 'https://speech.example.test/v1', apiKey: 'test-asr-secret' },
      });
      await host.dispatch({ type: 'set_agent_permission_mode', mode: 'auto_accept_edits' });
      const wav = tone(24_000);
      const { samples, blockAlign, sampleRate } = narrationPcm(wav);
      samples.fill(0, 0.7 * sampleRate * blockAlign, 1.5 * sampleRate * blockAlign);
      samples.fill(0, 2.1 * sampleRate * blockAlign);
      const filePath = join(directory, 'assets', 'voice.wav');
      writeFileSync(filePath, wav);
      await host.dispatch({ type: 'import_asset', filePath });
      const original = currentWork(host).assets[0];
      if (!original) throw new Error('缺少原录音');
      const clip = voiceClip('spoken', '旧字幕', 0);
      const payload = clip.takes[0]?.payload;
      if (payload?.kind !== 'narration') throw new Error('缺少旁白候选');
      payload.assetId = original.id;
      payload.secondaryText = 'Translation';
      clip.range.endTick = 180_000;
      await host.dispatch({
        type: 'command',
        command: { type: 'add_clip', trackId: 'voice', clip },
      });
      await host.dispatch({ type: 'align_voice_asr', clipId: clip.id, detectSilences: true });
      expect(String(pluginFetch.mock.calls[0]?.[0])).toContain('/audio/transcriptions');
      const voice = () => currentWork(host).tracks.find((t) => t.kind === 'voice')?.clips[0];
      const active = voice()?.takes.find((take) => take.id === voice()?.activeTakeId);
      expect(active?.payload).toMatchObject({
        text: '你好世界',
        assetId: original.id,
        secondaryText: 'Translation',
        words: [
          { text: '你好', startTick: 27_000 },
          { text: '世界', startTick: 96_000 },
        ],
      });
      const derived = currentWork(host).assets.find((asset) => asset.id !== original.id);
      expect(derived?.location).toMatchObject({
        kind: 'archived',
        path: expect.stringMatching(/^assets\/generated\/.+\.wav$/),
      });
      if (!derived) throw new Error('缺少去静音音频');
      expect(narrationPcm(readFileSync(join(directory, derived.location.path))).durationTicks).toBe(
        78_000,
      );
      expect(readFileSync(filePath)).toEqual(wav);
      const [rough] = cards(host);
      expect(rough?.status).toBe('pending');
      if (!rough) throw new Error('缺少粗剪修改卡');
      await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: clip.id } });
      expect(cards(host)[0]?.status).toBe('blocked_by_lock');
      await expect(
        host.dispatch({
          type: 'review_card',
          cardId: rough.cardId,
          action: 'accept',
        }),
      ).rejects.toThrow('定稿');
      await expect(host.dispatch({ type: 'align_voice_asr', clipId: clip.id })).rejects.toThrow(
        '定稿',
      );
      expect(pluginFetch).toHaveBeenCalledOnce();
      expect(voice()?.activeTakeId).toBe(active?.id);
      expect(JSON.stringify(host.getSnapshot())).not.toContain('test-asr-secret');
    },
    { pluginFetch },
  );
});

it('素材搜索展示实际候选，生成经后台任务归档，接受修改卡前不入轨且再次校验定稿锁', async () => {
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0zwAAAAASUVORK5CYII=';
  let finishGeneration: (response: Response) => void = () => {};
  const next = new Promise<Response>((resolve) => {
    finishGeneration = resolve;
  });
  const generated = () => Response.json({ data: [{ b64_json: png }] });
  const pluginFetch = vi
    .fn<typeof fetch>()
    .mockImplementationOnce(async () => generated())
    .mockImplementationOnce(() => next);
  await withMediaWork(
    async (host, directory, root) => {
      writeFileSync(join(root, 'cache-diagram.png'), Buffer.from(png, 'base64'));
      await host.dispatch({
        type: 'configure_plugin',
        pluginId: LOCAL_MEDIA_LIBRARY_PLUGIN_ID,
        enabled: true,
        settings: { libraryDir: root },
      });
      await host.dispatch({
        type: 'invoke_plugin_media_search',
        pluginId: LOCAL_MEDIA_LIBRARY_PLUGIN_ID,
        query: 'cache',
        limit: 1,
        mediaKind: 'image',
      });
      expect(host.getSnapshot().session.messages.at(-1)?.items[0]).toMatchObject({
        text: expect.stringContaining('cache-diagram.png'),
      });
      await host.dispatch({
        type: 'configure_plugin',
        pluginId: OPENAI_IMAGE_GEN_PLUGIN_ID,
        enabled: true,
        settings: { apiKey: 'test-image-secret' },
      });
      await host.dispatch({ type: 'set_agent_permission_mode', mode: 'full_access' });
      const request = {
        type: 'invoke_plugin_generate_media',
        pluginId: OPENAI_IMAGE_GEN_PLUGIN_ID,
        prompt: '缓存原理图',
      };
      await host.dispatch(request);
      await vi.waitFor(() => expect(host.getSnapshot().jobs[0]?.state.status).toBe('completed'));
      const [card] = cards(host);
      expect(card?.status).toBe('pending');
      expect(currentWork(host).tracks.every((track) => track.clips.length === 0)).toBe(true);
      const [asset] = currentWork(host).assets;
      if (!asset || !card) throw new Error('缺少生成素材或修改卡');
      expect(asset.location.kind).toBe('archived');
      expect(readFileSync(join(directory, asset.location.path))).toEqual(
        Buffer.from(png, 'base64'),
      );
      await host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'accept' });
      const overlay = () =>
        currentWork(host).tracks.find((track) => track.kind === 'overlay')?.clips[0];
      const clip = overlay();
      if (!clip) throw new Error('缺少已接受素材');

      await host.dispatch({ ...request, clipId: clip.id });
      expect(host.getSnapshot().jobs.some((job) => job.state.status === 'running')).toBe(true);
      await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: clip.id } });
      finishGeneration(generated());
      await vi.waitFor(() => expect(cards(host)).toHaveLength(2));
      expect(cards(host)[1]?.status).toBe('blocked_by_lock');
      expect(overlay()?.takes).toEqual(clip.takes);
      expect(currentWork(host).assets).toHaveLength(1);
      expect(JSON.stringify(host.getSnapshot())).not.toContain('test-image-secret');
    },
    { pluginFetch },
  );
});

import { nodeExecutable } from '../../__tests__/fixtures/node-executable.js';
import { createHash } from 'node:crypto';
import {
  existsSync,
  linkSync,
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
import { AppConfigStore } from '../../infra/config/config-store.js';
import {
  LOCAL_MEDIA_LIBRARY_PLUGIN_ID,
  OPENAI_IMAGE_GEN_PLUGIN_ID,
  OPENAI_SPEECH_PLUGIN_ID,
  PEXELS_MEDIA_PLUGIN_ID,
} from '../../domains/plugins/plugin-host.js';
import { WorkRepository } from '../../domains/work/storage/work-repository.js';
import { WorkbenchHostController } from '../workbench-controller.js';
import { narrationPcm } from '../../infra/media/wav.js';
import {
  acceptCardRequest,
  applyFixture,
  acceptEdit,
  callDirector,
  currentWork,
  tone,
  voiceClip,
  withMediaWork,
} from '../../__tests__/fixtures/media-fixtures.js';

it('设置复查缓存用量不变时跳过整份快照，显式清理仍通知窗口', async () => {
  await withMediaWork(async (host) => {
    await host.dispatch({ type: 'refresh_analysis_cache' });
    const listener = vi.fn();
    const unsubscribe = host.subscribe(listener);
    try {
      await host.dispatch({ type: 'refresh_analysis_cache' });
      expect(listener).not.toHaveBeenCalled();
      await host.dispatch({ type: 'clear_analysis_cache' });
      expect(listener).toHaveBeenCalled();
      expect(host.getSnapshot().analysisCacheBytes).toBe(0);
    } finally {
      unsubscribe();
    }
  });
});

const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');

function cards(host: WorkbenchHostController) {
  return host
    .getSnapshot()
    .session.messages.flatMap((message) =>
      message.items.flatMap((item) => (item.kind === 'modification' ? [item.card] : [])),
    );
}

async function createEpisodes(
  host: WorkbenchHostController,
  root: string,
  styleTemplate: CourseStyleTemplate,
) {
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
      visualTheme: styleTemplate.visualTheme,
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
    applyFixture(host, { type: 'add_clip', trackId: 'voice', clip });
  }
  return source;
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
    const source = await createEpisodes(host, root, styleTemplate);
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
    applyFixture(host, { type: 'set_aspect_ratio', aspectRatio: '16:9' });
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
    applyFixture(host, { type: 'set_aspect_ratio', aspectRatio: '9:16' });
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

it('兄弟课节损坏或课程索引刷新失败时，已打开课节仍保存并广播最新画面', async () => {
  await withMediaWork(async (host, _directory, root) => {
    const directory = join(root, 'course');
    await host.dispatch({ type: 'create_course', directory, title: '课程' });
    await host.dispatch({ type: 'create_course_episode', title: '当前课节' });
    await host.dispatch({ type: 'create_course_episode', title: '兄弟课节' });
    const [active, sibling] = host.getSnapshot().course?.course.episodes ?? [];
    if (!active || !sibling) throw new Error('缺少课节');
    await host.dispatch({ type: 'open_course_episode', episodeId: active.id });
    const manifest = join(directory, sibling.relativeDir, 'linetest.json');
    writeFileSync(manifest, '{');
    const listener = vi.fn();
    const unsubscribe = host.subscribe(listener);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      applyFixture(host, {
        type: 'add_clip',
        trackId: 'voice',
        clip: voiceClip('current', '继续编辑'),
      });
      expect(listener).toHaveBeenLastCalledWith(
        expect.objectContaining({
          course: expect.objectContaining({
            episodes: [
              expect.objectContaining({ episodeId: active.id, exists: true, clipCount: 1 }),
              expect.objectContaining({ episodeId: sibling.id, exists: false, clipCount: 0 }),
            ],
          }),
        }),
      );
      // 硬链接触发课程路径校验失败，单集仍能将最新快照广播给订阅者。
      linkSync(manifest, join(root, 'alias.json'));
      applyFixture(host, { type: 'set_aspect_ratio', aspectRatio: '9:16' });
      expect(listener).toHaveBeenLastCalledWith(
        expect.objectContaining({
          course: null,
          view: expect.objectContaining({
            work: expect.objectContaining({ aspectRatio: '9:16' }),
          }),
        }),
      );
      expect(logged).toHaveBeenCalledWith('课程快照刷新失败', expect.any(Error));
      expect(
        JSON.parse(readFileSync(join(directory, active.relativeDir, 'linetest.json'), 'utf8')),
      ).toMatchObject({ aspectRatio: '9:16' });
    } finally {
      unsubscribe();
      logged.mockRestore();
    }
  });
});

it.each([undefined, 'fixed-element'])(
  '当前课节有定稿锁 %j 时拒绝同步课程风格',
  async (elementId) => {
    await withMediaWork(async (host, _directory, root) => {
      await host.dispatch({
        type: 'create_course',
        directory: join(root, 'course'),
        title: '课程',
      });
      await host.dispatch({ type: 'create_course_episode', title: '当前课节' });
      const [episode] = host.getSnapshot().course?.course.episodes ?? [];
      if (!episode) throw new Error('缺少课节');
      await host.dispatch({ type: 'open_course_episode', episodeId: episode.id });
      applyFixture(host, [
        { type: 'set_aspect_ratio', aspectRatio: '9:16' },
        { type: 'add_clip', trackId: 'voice', clip: voiceClip('fixed', '定稿') },
        { type: 'lock_clip', clipId: 'fixed', ...(elementId && { elementId }) },
      ]);
      const before = currentWork(host);
      await expect(host.dispatch({ type: 'apply_course_style' })).rejects.toThrow('已定稿片段');
      expect(currentWork(host)).toEqual(before);
    });
  },
);

it('旁白调时可撤销，定稿后修改受阻，双语字幕及 FFmpeg 导出配置走正式请求', async () => {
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
      applyFixture(host, { type: 'add_clip', trackId: 'voice', clip });
      const range = () => currentWork(host).tracks.find((t) => t.kind === 'voice')?.clips[0]?.range;
      const retime = { ops: [{ op: 'update_clip', clipId: clip.id, durationSec: 1.5 }] };
      await acceptEdit(host, 'edit_timeline', retime);
      expect(range()?.endTick).toBe(90_000);
      await host.dispatch({ type: 'undo' });
      expect(range()).toEqual(clip.range);
      await host.dispatch({
        type: 'command',
        command: { type: 'lock_clip', clipId: clip.id },
      });
      await expect(callDirector(host, 'edit_timeline', retime)).resolves.toMatchObject({
        card: { status: 'blocked_by_lock' },
      });
      expect(range()).toEqual(clip.range);

      const outputPath = join(root, 'bilingual.srt');
      await host.dispatch({ type: 'export_subtitles', format: 'srt', outputPath, bilingual: true });
      expect(readFileSync(outputPath, 'utf8')).toContain('第一句。\nRead the first sentence.');

      const ffmpegPath = nodeExecutable(root, 'ffmpeg');
      await host.dispatch({ type: 'set_ffmpeg_path', path: ffmpegPath });
      expect(host.getSnapshot().ffmpegPath).toBe(ffmpegPath);
      const config = new AppConfigStore(join(root, 'config'));
      expect(config.read().ffmpegPath).toBe(ffmpegPath);
      await host.dispatch({ type: 'start_export' });
      expect(exportWork.mock.calls[0]?.[3]).toMatchObject({ ffmpegPath });
      expect(exportWork.mock.calls[0]?.[3]?.heartbeat).toEqual(expect.any(Function));
      await host.dispatch({ type: 'set_ffmpeg_path', path: null });
      expect(host.getSnapshot().ffmpegPath).toBeNull();
      expect(config.read().ffmpegPath).toBeUndefined();
      await host.dispatch({ type: 'start_export' });
      expect(exportWork.mock.calls[1]?.[3]).toMatchObject({ ffmpegPath: null });
      expect(exportWork.mock.calls[1]?.[3]?.heartbeat).toEqual(expect.any(Function));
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
    const ffmpegPath = nodeExecutable(root, 'ffmpeg');
    const marker = join(root, 'called');
    writeFileSync(
      ffmpegPath,
      `#!${process.execPath}\nrequire("node:fs").appendFileSync(${JSON.stringify(marker)},process.argv.slice(2).join(" ")+"\\n");console.log("ffmpeg version test\\nconfiguration: --enable-gpl")`,
      { mode: 0o700 },
    );
    const filePath = join(root, 'synthetic.mp4');
    writeFileSync(filePath, 'synthetic media bytes');
    await host.dispatch({ type: 'set_ffmpeg_path', path: ffmpegPath });
    await host.dispatch({ type: 'import_asset', filePath });
    expect(currentWork(host).assets).toMatchObject([
      { kind: 'video', location: { path: filePath } },
    ]);
    await vi.waitFor(
      () => expect(existsSync(marker) && readFileSync(marker, 'utf8').trim().length > 0).toBe(true),
      { timeout: 3_000 },
    );
    // 导入视频后会先后触发代理生成与后台素材分析，两者均应在 -version 许可证校验阶段拦截 GPL FFmpeg。
    const calls = readFileSync(marker, 'utf8').trim().split('\n');
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls.every((line) => line === '-version')).toBe(true);
  });
});

async function importSpokenClip(host: WorkbenchHostController, directory: string) {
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
  applyFixture(host, { type: 'add_clip', trackId: 'voice', clip });
  return { wav, filePath, original, clip };
}

it('ASR 转写和去静音 WAV 均先建待审卡，定稿时两个版本都无法接受', async () => {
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
      const { wav, filePath, original, clip } = await importSpokenClip(host, directory);
      await host.dispatch({ type: 'set_agent_permission_mode', mode: 'full_access' });
      const current = host['current'];
      if (!current) throw Error('缺少作品');
      await host['alignVoice'](current, clip.id);
      expect(String(pluginFetch.mock.calls[0]?.[0])).toContain('/audio/transcriptions');
      const voice = () => currentWork(host).tracks.find((t) => t.kind === 'voice')?.clips[0];
      expect(voice()).toEqual(clip);
      const [transcript, rough] = cards(host);
      if (!transcript || !rough) throw new Error('缺少两张待审修改卡');
      expect(cards(host).map(({ status }) => status)).toEqual(['pending', 'pending']);
      expect(transcript.commands[0]).toMatchObject({
        take: {
          payload: {
            text: '你好世界',
            assetId: original.id,
            secondaryText: 'Translation',
            words: [
              { text: '你好', startTick: 27_000 },
              { text: '世界', startTick: 96_000 },
            ],
          },
        },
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
      await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: clip.id } });
      expect(cards(host).map(({ status }) => status)).toEqual([
        'blocked_by_lock',
        'blocked_by_lock',
      ]);
      for (const { cardId } of [transcript, rough])
        await expect(host.dispatch(acceptCardRequest(host, cardId))).rejects.toThrow('定稿');
      await expect(host['alignVoice'](current, clip.id)).rejects.toThrow('定稿');
      expect(pluginFetch).toHaveBeenCalledOnce();
      expect(voice()?.activeTakeId).toBe(clip.activeTakeId);
      await host.dispatch({ type: 'command', command: { type: 'unlock_clip', clipId: clip.id } });
      await host.dispatch(acceptCardRequest(host, transcript.cardId));
      expect(voice()?.takes.at(-1)?.payload).toMatchObject({
        text: '你好世界',
        assetId: original.id,
      });
      expect(JSON.stringify(host.getSnapshot())).not.toContain('test-asr-secret');
    },
    { pluginFetch },
  );
});

it('导入音频的识别先生成待审卡，接受后沿用原素材在旁白轨播放一次', async () => {
  const pluginFetch = vi
    .fn<typeof fetch>()
    .mockImplementation(async () =>
      Response.json({ words: [{ word: '口播', start: 0.1, end: 0.7 }] }),
    );
  await withMediaWork(
    async (host, directory) => {
      await host.dispatch({
        type: 'configure_plugin',
        pluginId: OPENAI_SPEECH_PLUGIN_ID,
        enabled: true,
        settings: { baseUrl: 'https://speech.example.test/v1' },
      });
      const filePath = join(directory, 'assets/imported.wav');
      writeFileSync(filePath, tone());
      await host.dispatch({ type: 'import_asset', filePath, insertAtTick: 30_000 });
      const before = currentWork(host);
      const [asset] = before.assets;
      const clip = before.tracks.find(({ kind }) => kind === 'audio')?.clips[0];
      if (!asset || !clip) throw new Error('导入音频未成功落轨');

      const current = host['current'];
      if (!current) throw Error('缺少作品');
      await host['alignVoice'](current, clip.id);
      expect(currentWork(host)).toEqual(before);
      const [card] = cards(host);
      if (!card) throw new Error('缺少对齐修改卡');
      expect(card.status).toBe('pending');
      await host.dispatch(acceptCardRequest(host, card.cardId));
      const after = currentWork(host);
      const narration = after.tracks.find(({ kind }) => kind === 'voice')?.clips[0];
      expect(narration?.range).toEqual(clip.range);
      expect(
        narration?.takes.find(({ id }) => id === narration.activeTakeId)?.payload,
      ).toMatchObject({
        kind: 'narration',
        text: '口播',
        assetId: asset.id,
        words: [{ text: '口播', startTick: 6_000, endTick: 42_000 }],
      });
      expect(narration?.takes[0]).toEqual(clip.takes[0]);
      expect(after.tracks.find(({ kind }) => kind === 'audio')?.clips).toEqual([]);
      expect(after.assets).toEqual(before.assets);
    },
    { pluginFetch },
  );
});

it('第三方素材检索工具遮盖回显中的已配置密钥', async () => {
  const apiKey = 'synthetic-pexels-key';
  const token = 'synthetic-echo-token';
  const title = '带有 ' + apiKey + ' 和 ' + token + ' 的标题';
  const pluginFetch = vi.fn<typeof fetch>().mockImplementation(async (url) =>
    Response.json(
      String(url).includes('/videos/search')
        ? { videos: [] }
        : {
            photos: [
              { id: 1, alt: title, src: { original: 'https://images.example.test/image.jpg' } },
            ],
          },
    ),
  );
  await withMediaWork(
    async (host) => {
      await host.dispatch({
        type: 'configure_plugin',
        pluginId: PEXELS_MEDIA_PLUGIN_ID,
        enabled: true,
        settings: { apiKey, token },
      });
      const items = await host.pluginHost.searchMedia(
        PEXELS_MEDIA_PLUGIN_ID,
        '缓存',
        new AbortController().signal,
      );
      expect(items[0]?.title).toBe('带有 [REDACTED] 和 [REDACTED] 的标题');
    },
    { pluginFetch },
  );
});

async function configureImages(host: WorkbenchHostController, root: string, png: string) {
  writeFileSync(join(root, 'cache-diagram.png'), Buffer.from(png, 'base64'));
  await host.dispatch({
    type: 'configure_plugin',
    pluginId: LOCAL_MEDIA_LIBRARY_PLUGIN_ID,
    enabled: true,
    settings: { libraryDir: root },
  });
  const items = await host.pluginHost.searchMedia(
    LOCAL_MEDIA_LIBRARY_PLUGIN_ID,
    'cache',
    new AbortController().signal,
  );
  expect(items[0]?.title).toBe('cache-diagram.png');
  await host.dispatch({
    type: 'configure_plugin',
    pluginId: OPENAI_IMAGE_GEN_PLUGIN_ID,
    enabled: true,
    settings: { apiKey: 'test-image-secret' },
  });
}

it('素材搜索展示实际候选，生成经导演工具归档，接受修改卡前不入轨且再次校验定稿锁', async () => {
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
      await configureImages(host, root, png);
      const request = {
        source: 'generate',
        pluginId: OPENAI_IMAGE_GEN_PLUGIN_ID,
        prompt: '缓存原理图',
      };
      const imported = await callDirector(host, 'inspect_media', { importFrom: request });
      if (!('assetId' in imported) || !imported.assetId) throw new Error('缺少生成图片');
      const { assetId } = imported;
      expect(imported).toMatchObject({ kind: 'image', deduplicated: false });
      expect(cards(host)).toEqual([]);
      await callDirector(host, 'edit_timeline', {
        ops: [{ op: 'place_media', assetId, track: 'overlay' }],
      });
      const [card] = cards(host);
      expect(card?.status).toBe('pending');
      expect(currentWork(host).tracks.every((track) => track.clips.length === 0)).toBe(true);
      const [asset] = currentWork(host).assets;
      if (!asset || !card) throw new Error('缺少生成素材或修改卡');
      expect(asset.location.kind).toBe('archived');
      expect(readFileSync(join(directory, asset.location.path))).toEqual(
        Buffer.from(png, 'base64'),
      );
      await host.dispatch(acceptCardRequest(host, card.cardId));
      const overlay = () =>
        currentWork(host).tracks.find((track) => track.kind === 'overlay')?.clips[0];
      const clip = overlay();
      if (!clip) throw new Error('缺少已接受素材');

      const generation = callDirector(host, 'inspect_media', { importFrom: request });
      await vi.waitFor(() => expect(pluginFetch).toHaveBeenCalledTimes(2));
      await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: clip.id } });
      finishGeneration(generated());
      await expect(generation).resolves.toMatchObject({ assetId, deduplicated: true });
      expect(cards(host)).toHaveLength(1);
      await callDirector(host, 'edit_timeline', {
        commands: [
          {
            type: 'add_take',
            clipId: clip.id,
            take: {
              id: 'next',
              label: '替换',
              payload: { kind: 'media', stream: 'visual', assetId },
            },
          },
          { type: 'switch_take', clipId: clip.id, takeId: 'next' },
        ],
      });
      const blocked = cards(host)[1];
      if (!blocked) throw new Error('缺少被定稿锁拦住的修改卡');
      expect(blocked.status).toBe('blocked_by_lock');
      await expect(host.dispatch(acceptCardRequest(host, blocked.cardId))).rejects.toThrow(
        '定稿锁',
      );
      expect(overlay()?.takes).toEqual(clip.takes);
      expect(currentWork(host).assets).toHaveLength(1);
      expect(JSON.stringify(host.getSnapshot())).not.toContain('test-image-secret');
    },
    { pluginFetch },
  );
});

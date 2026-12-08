import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  AGENT_PRESETS,
  agentCacheKey,
  AspectRatioSchema,
  AssetRecordSchema,
  ClipSchema,
  createMediaClip,
  DesktopRequestSchema,
  EditProposalSchema,
  IdSchema,
  mediaTrackKind,
  PublishedScenePathSchema,
  WorkbenchSnapshotSchema,
  WorkDocumentSchema,
  type AppConfig,
  type AssetRecord,
  type DesktopRequest,
  type ExportPreset,
  type PreferredAgent,
  type PortraitReflowWarning,
  type ProposedCommand,
  type SessionConfigItem,
  type WorkCommand,
  type WorkbenchSnapshot,
  type WorkDocument,
  type WorkSnapshotEntry,
} from '@linetest/contracts';
import { buildSilentPacingCommands, planPortraitReflow } from '@linetest/core';
import { AcpHostManager } from './acp-host.js';
import { AcpPolicy, workPath } from './acp-policy.js';
import { ingestAsset, ingestGeneratedMedia, readAssetBytes } from './asset-ingest.js';
import { alignVoiceClipWithAsr } from './asr-align.js';
import { createFileAtomic, writeFileAtomic } from './atomic-fs.js';
import { buildSceneTemplate } from './scene-templates.js';
import { synthesizeSfxPreset } from './sfx-synth.js';
import {
  loadCompiledCustomScene,
  loadRawCustomScene,
  transpileCustomSceneSource,
  validateCustomScenePath,
} from './custom-scene-compiler.js';
import { runExportPreflight } from './export-preflight.js';
import { generateNarration, type TtsSynthesizer } from './tts-service.js';
import { exportSubtitles } from './subtitle-exporter.js';
import { AppConfigStore } from './config-store.js';
import {
  AgentCacheStore,
  mergeCachedSelection,
  type AgentCatalogCache,
} from './agent-cache-store.js';
import { probeAgentConfigs } from './agent-catalog-probe.js';
import { JobQueue } from './job-queue.js';
import { PluginHost } from './plugin-host.js';
import {
  coreDomain,
  unavailableFrames,
  type FrameInspectorPort,
  type WorkDomainPort,
} from './ports.js';
import { SessionLog } from './session-log.js';
import { videoTool } from './video-tools.js';
import { WorkEditor } from './work-editor.js';
import { WorkRepository } from './work-repository.js';
import { MacCaptureHost } from './mac-capture-host.js';
import { nativeCaptureRunner, type CaptureRunner } from './mac-capture-runner.js';
import { registeredCaptureEvents } from './capture-events.js';
import { trimCaptureIdles } from './capture-edit.js';
import { CourseService } from './course-service.js';
import { ensureVideoProxy } from './proxy-manager.js';

interface HostOptions {
  captureRunner?: CaptureRunner;
  config?: AppConfigStore;
  systemTheme?: () => 'dark' | 'light';
  domain?: WorkDomainPort;
  frames?: FrameInspectorPort;
  chooseDirectory?: () => Promise<string | undefined>;
  chooseCourseDirectory?: (action: 'create_course' | 'open_course') => Promise<string | undefined>;
  chooseAssetFile?: () => Promise<string | undefined>;
  detectAgents?: () => Promise<readonly PreferredAgent[]>;
  /** 打开作品或切换通道后是否自动后台预热 ACP 会话并启用本机配置缓存预填充。 */
  autoConnectAgent?: boolean;
  /** 可注入测试替身以覆盖后台模型目录探测。 */
  probeAgent?: (agent: PreferredAgent, signal: AbortSignal) => Promise<SessionConfigItem[]>;
  /** 可注入测试替身以覆盖插件发起的网络请求。 */
  pluginFetch?: typeof fetch;
  ttsSynthesizer?: TtsSynthesizer;
  authorizedSources?: (workDir: string) => readonly string[];
  bridgeEntry?: string;
  exportWork?: (
    work: WorkDocument,
    preset: ExportPreset,
    path: string | undefined,
    signal: AbortSignal,
    progress: (fraction: number) => void,
    workDirectory: string,
    options: { ffmpegPath: string | null },
  ) => Promise<string>;
}
interface OpenWork {
  capture: MacCaptureHost;
  editor: WorkEditor;
  acp: AcpHostManager;
  queue: JobQueue;
  snapshots: WorkSnapshotEntry[];
  media: AbortController;
  portraitWarnings: PortraitReflowWarning[];
  pendingSeek?: { id: string; tick: number };
}
/** 作品与智能体切换共用生命周期队列，人工确认和工具请求能在提示挂起期间继续执行。 */
export class WorkbenchHostController {
  private current: OpenWork | undefined;
  private readonly course: CourseService;
  private readonly config: AppConfigStore;
  private readonly agentCacheStore: AgentCacheStore;
  readonly pluginHost: PluginHost;
  private agentCache: AgentCatalogCache;
  private preferences: AppConfig;
  private detectedAgents: readonly PreferredAgent[] = [];
  private readonly probingKeys = new Set<string>();
  private readonly listeners = new Set<(snapshot: WorkbenchSnapshot) => void>();
  private lifecycle: Promise<void> = Promise.resolve();
  private closed = false;
  private readonly shutdown = new AbortController();
  constructor(private readonly options: HostOptions = {}) {
    this.config = options.config ?? new AppConfigStore();
    this.course = new CourseService(this.config.path);
    this.preferences = this.config.read();
    this.pluginHost = new PluginHost(this.preferences.plugins, options.pluginFetch);
    this.agentCacheStore = new AgentCacheStore(this.config.configDir);
    const diskCache = this.agentCacheStore.read();
    // 兼容旧版 config.json 中的 agentConfigCache，同时以独立 agent-cache.json 为主缓存。
    this.agentCache = {
      ...diskCache,
      configs: { ...this.preferences.agentConfigCache, ...diskCache.configs },
    };
    if (options.autoConnectAgent && this.agentCache.detectedAgents.length > 0) {
      this.detectedAgents = this.agentCache.detectedAgents;
    }
    if (options.detectAgents) {
      void options
        .detectAgents()
        .then((found) => {
          if (this.closed) return;
          this.detectedAgents = found;
          this.writeAgentCache({ ...this.agentCache, detectedAgents: [...found] });
          const pref = this.preferences.preferredAgent;
          const isStalePreset =
            pref !== null &&
            AGENT_PRESETS.some(
              (p) =>
                p.id === pref.id &&
                p.command === pref.command &&
                p.args.length === pref.args.length &&
                p.args.every((a, i) => a === pref.args[i]),
            ) &&
            !found.some((f) => f.id === pref.id && f.command === pref.command);
          if (isStalePreset && found.length > 0) {
            // 上次选中的预设通道在本机不存在时，自动回落为按本机已装通道探测。
            this.writeConfig({ ...this.preferences, preferredAgent: null });
            if (this.current) {
              const opened = this.current;
              void this.sequence(async () => {
                if (this.current !== opened) return;
                await opened.acp.close();
                opened.acp = this.makeHost(opened.editor, opened.queue);
                this.hydrateAndWarmup(opened);
              });
            }
          } else if (this.current && this.options.autoConnectAgent) {
            this.hydrateAndWarmup(this.current);
          }
          if (this.options.autoConnectAgent) {
            void this.probeMissingCatalogs(found);
          }
          this.broadcast();
        })
        .catch(() => {});
    }
  }
  private courseSnapshot() {
    try {
      return this.course.snapshot();
    } catch (error) {
      // 课程是派生视图，索引故障不能让已成功落盘的单节编辑看起来失败。
      console.error('课程快照刷新失败', error);
      return null;
    }
  }
  getSnapshot(): WorkbenchSnapshot {
    const opened = this.current,
      editor = opened?.editor;
    return WorkbenchSnapshotSchema.parse({
      view: editor?.view() ?? { status: 'empty' },
      capture: opened?.capture.state,
      captureInsertAtTick: opened?.capture.insertAtTick,
      lastCapturedClipId: opened?.capture.lastClipId,
      captureError: opened?.capture.failure?.message,
      undoCount: editor?.undoCount ?? 0,
      redoCount: editor?.redoCount ?? 0,
      snapshots: opened?.snapshots ?? [],
      recentWorks: this.preferences.recentWorks,
      course: this.courseSnapshot(),
      recentCourses: this.preferences.recentCourses,
      ffmpegPath: this.preferences.ffmpegPath ?? null,
      portraitWarnings: opened?.portraitWarnings,
      pendingSeekTick: opened?.pendingSeek?.tick,
      pendingSeekId: opened?.pendingSeek?.id,
      jobs: editor?.repo.index.jobs() ?? [],
      preferredAgent: this.preferences.preferredAgent,
      agentPermissionMode: this.preferences.agentPermissionMode,
      detectedAgents: this.detectedAgents,
      agentConfigs: this.agentCache.configs,
      plugins: this.pluginHost.summaries(),
      session: editor?.log.state ?? {
        connection: { status: 'disconnected' },
        messages: [],
        configOptions: [],
        prompting: false,
        conversations: [],
      },
      uiTheme: this.config.resolveTheme(
        this.preferences.uiTheme,
        this.options.systemTheme ?? (() => 'dark'),
      ),
    });
  }
  subscribe(listener: (s: WorkbenchSnapshot) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  broadcast = () => {
    if (!this.listeners.size) return;
    const value = this.getSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(value);
      } catch (e) {
        console.error('快照广播失败', e);
      }
    }
  };
  private writeConfig(config: AppConfig) {
    this.config.write(config);
    this.preferences = config;
  }
  private writeAgentCache(cache: AgentCatalogCache) {
    this.agentCache = cache;
    try {
      this.agentCacheStore.write(cache);
    } catch (e) {
      console.error('写入智能体目录缓存失败', e);
    }
  }
  private effectiveAgent(): PreferredAgent | null {
    return this.preferences.preferredAgent ?? this.detectedAgents[0] ?? null;
  }
  private cachedConfigsFor(agent: PreferredAgent): readonly SessionConfigItem[] | undefined {
    return this.agentCache.configs[agentCacheKey(agent)];
  }
  private saveAgentConfigs(agent: PreferredAgent, options: SessionConfigItem[]) {
    const key = agentCacheKey(agent);
    const prev = this.agentCache.configs[key];
    const now = new Date().toISOString();
    const unchanged = prev && JSON.stringify(prev) === JSON.stringify(options);
    if (unchanged && this.agentCache.updatedAt[key]) return;
    this.writeAgentCache({
      ...this.agentCache,
      configs: { ...this.agentCache.configs, [key]: options },
      updatedAt: { ...this.agentCache.updatedAt, [key]: now },
    });
    if (!unchanged) this.broadcast();
  }
  /** 静默探测尚无本地缓存（或已过期）的其它已装通道，写入 agent-cache.json 后立刻回收探测进程。 */
  private async probeMissingCatalogs(agents: readonly PreferredAgent[], force = false) {
    const active = this.effectiveAgent();
    const activeKey = active ? agentCacheKey(active) : undefined;
    for (const agent of agents) {
      if (this.closed || this.shutdown.signal.aborted) return;
      const key = agentCacheKey(agent);
      if (!force && this.current && key === activeKey) continue;
      if (!force && !this.agentCacheStore.isStale(this.agentCache, agent)) continue;
      await this.refreshAgentCatalog(agent);
    }
  }
  private async refreshAgentCatalog(agent: PreferredAgent) {
    const key = agentCacheKey(agent);
    if (this.probingKeys.has(key) || this.closed) return;
    this.probingKeys.add(key);
    try {
      const probe = this.options.probeAgent ?? probeAgentConfigs;
      const fresh = await probe(agent, this.shutdown.signal);
      if (this.closed || !fresh.length) return;
      const merged = mergeCachedSelection(fresh, this.agentCache.configs[key]);
      this.saveAgentConfigs(agent, merged);
      const active = this.effectiveAgent();
      if (
        this.current &&
        active &&
        agentCacheKey(active) === key &&
        this.current.editor.log.state.connection.status !== 'ready'
      ) {
        this.current.editor.log.configure(merged);
      }
    } catch {
      // 单个通道后台探测失败时保留旧缓存，不影响主工作台与其它通道。
    } finally {
      this.probingKeys.delete(key);
    }
  }
  /** 仅在启用自动预热时，先用本机缓存秒显上次模型配置，再在后台建立 ACP 会话。 */
  private hydrateAndWarmup(opened: OpenWork) {
    if (!this.options.autoConnectAgent) return;
    if (opened.editor.log.state.configOptions.length === 0) {
      const target = this.effectiveAgent();
      const cached = target ? this.cachedConfigsFor(target) : undefined;
      if (cached?.length) {
        opened.editor.log.configure(
          cached.map((item) => ({ ...item, options: [...item.options] })),
        );
      }
    }
    void opened.acp.warmup();
  }
  private makeHost(editor: WorkEditor, queue: JobQueue) {
    const directory = editor.repo.directory;
    return new AcpHostManager({
      directory,
      preferredAgent: this.preferences.preferredAgent,
      permissionMode: () => this.preferences.agentPermissionMode,
      log: editor.log,
      policy: new AcpPolicy(
        directory,
        this.options.authorizedSources?.(directory),
        this.config.path,
      ),
      cachedConfigs: (agent) => this.cachedConfigsFor(agent),
      onConfigs: (agent, options) => this.saveAgentConfigs(agent, options),
      pluginTools: () => this.pluginHost.listAgentTools(),
      ...(this.options.bridgeEntry ? { bridgeEntry: this.options.bridgeEntry } : {}),
      tool: (name, input, signal) => {
        if (this.current?.editor !== editor) throw new Error('作品已关闭');
        const current = this.current;
        const exportWork = this.options.exportWork;
        const ffmpegPath = this.preferences.ffmpegPath ?? null;
        return videoTool(
          editor,
          queue,
          this.options.frames ?? unavailableFrames,
          name,
          input,
          signal,
          {
            speechEngine: () => {
              const plugin = this.pluginHost.activeSpeechPlugin();
              if (plugin) {
                const label =
                  this.pluginHost.summaries().find((item) => item.id === plugin.id)?.name ??
                  plugin.id;
                return { provider: plugin.id, label, configured: true };
              }
              if (this.options.ttsSynthesizer)
                return { provider: 'injected', label: '自定义测试配音', configured: true };
              return {
                provider: 'system',
                label: process.platform === 'darwin' ? 'macOS 系统语音' : '未配置外部配音服务',
                configured: process.platform === 'darwin',
              };
            },
            speechSynthesizer: (jobSignal) =>
              this.options.ttsSynthesizer ?? this.pluginHost.activeSpeechSynthesizer(jobSignal),
            defaultVoiceKey: () => this.pluginHost.activeSpeechCacheKey(),
            defaultExportPreset: () => this.preferences.defaultExportPreset,
            saveExportSnapshot: (label) => {
              current.snapshots.unshift(editor.repo.saveSnapshot(label));
              this.broadcast();
            },
            ...(exportWork && {
              exportWork: (...args) => exportWork(...args, { ffmpegPath }),
            }),
          },
        );
      },
      staged: (path, selection) => editor.staged(path, selection?.clipId),
    });
  }
  private async detach() {
    const current = this.current;
    this.current = undefined;
    if (!current) return;
    try {
      current.media.abort();
      current.queue.close();
      try {
        await current.capture.cancel();
      } finally {
        await current.acp.close();
      }
    } finally {
      current.editor.repo.close();
    }
  }
  private async open(
    req: Extract<DesktopRequest, { type: 'open_work' | 'create_work' }>,
    episode?: { id: string; seekToTick?: number | undefined },
  ) {
    const directory = req.directory ?? (await this.options.chooseDirectory?.());
    if (!directory) return;
    const pendingSeek =
      episode?.seekToTick === undefined
        ? undefined
        : { id: randomUUID(), tick: episode.seekToTick };
    if (
      req.type === 'open_work' &&
      this.current?.editor.repo.directory === realpathSync.native(directory) &&
      !this.current.editor.repo.requiresReopen
    ) {
      if (episode) this.course.setActiveEpisode(episode.id);
      else if (this.course.activeEpisodeId) this.course.setActiveEpisode(null);
      if (pendingSeek) this.current.pendingSeek = pendingSeek;
      else delete this.current.pendingSeek;
      this.broadcast();
      return;
    }
    if (this.course.activeEpisodeId) this.course.setActiveEpisode(null);
    let repo: WorkRepository | undefined;
    try {
      await this.detach();
      const domain = this.options.domain ?? coreDomain;
      const repository =
        req.type === 'create_work'
          ? WorkRepository.create(directory, domain.create(req.title, req.aspectRatio ?? '16:9'))
          : WorkRepository.open(directory);
      repo = repository;
      const editor = new WorkEditor(
        repo,
        new SessionLog(repo.index, this.broadcast),
        domain,
        this.broadcast,
        () => this.preferences.agentPermissionMode !== 'approval_required',
      );
      const queue = new JobQueue();
      queue.subscribe((job) => {
        repository.index.saveJob(job);
        if (this.current?.editor === editor) this.broadcast();
      });
      const acp = this.makeHost(editor, queue);
      const snapshots = repo.listSnapshots();
      editor.view();
      this.writeConfig({
        ...this.preferences,
        recentWorks: [
          {
            path: repo.directory,
            title: repo.work.metadata.title,
            aspectRatio: repo.work.aspectRatio,
            updatedAt: new Date().toISOString(),
          },
          ...this.preferences.recentWorks.filter((r) => r.path !== repository.directory),
        ].slice(0, 20),
      });
      const capture = new MacCaptureHost(
        editor,
        this.options.captureRunner ?? nativeCaptureRunner,
        this.broadcast,
      );
      if (episode) this.course.setActiveEpisode(episode.id);
      this.current = {
        editor,
        acp,
        queue,
        snapshots,
        capture,
        media: new AbortController(),
        portraitWarnings: [],
        ...(pendingSeek && { pendingSeek }),
      };
      this.hydrateAndWarmup(this.current);
    } catch (e) {
      this.current = undefined;
      if (this.course.activeEpisodeId) this.course.setActiveEpisode(null);
      repo?.close();
      throw e;
    } finally {
      this.broadcast();
    }
  }
  /** 目录选择和课节切换与作品写锁共用生命周期队列。 */
  private async openCourse(
    req: Extract<DesktopRequest, { type: 'open_course' | 'create_course' }>,
  ) {
    const directory = req.directory ?? (await this.options.chooseCourseDirectory?.(req.type));
    if (!directory) return;
    const opened =
      req.type === 'create_course'
        ? this.course.createCourse(directory, req)
        : this.course.openCourse(directory);
    try {
      await this.detach();
      this.writeConfig({
        ...this.preferences,
        recentCourses: [
          {
            path: opened.courseDirectory,
            title: opened.course.metadata.title,
            aspectRatio: opened.course.styleTemplate.aspectRatio,
            updatedAt: new Date().toISOString(),
          },
          ...this.preferences.recentCourses.filter((r) => r.path !== opened.courseDirectory),
        ].slice(0, 20),
      });
    } finally {
      this.broadcast();
    }
  }
  /** 延迟处理后必须仍指向原作品，任务取消、关闭或磁盘异常都禁止落盘。 */
  private assertOpen(current: OpenWork, signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.closed || this.current !== current) throw new Error('原作品已关闭');
    if (current.editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
  }
  private prepareVideoProxy(current: OpenWork, asset: AssetRecord) {
    if (asset.kind === 'video') {
      void ensureVideoProxy(
        current.editor.repo.directory,
        asset,
        this.preferences.ffmpegPath,
        current.media.signal,
      );
    }
  }
  private async alignVoice(
    current: OpenWork,
    req: Extract<DesktopRequest, { type: 'align_voice_asr' }>,
  ) {
    const { editor, media } = current;
    const { repo } = editor;
    const before = repo.work;
    const signal = AbortSignal.any([media.signal, this.shutdown.signal]);
    const alignment = await alignVoiceClipWithAsr(
      before,
      repo.directory,
      req.clipId,
      (audio, signal) => this.pluginHost.alignAudio(audio, signal, req.pluginId),
      {
        signal,
        ...(req.detectSilences === undefined ? {} : { detectSilences: req.detectSilences }),
      },
    );
    await this.sequence(async () => {
      const check = () => {
        this.assertOpen(current, signal);
        if (before !== repo.work) throw new Error('识别期间作品已修改，请重新发起口播对齐');
      };
      check();
      const transcript = EditProposalSchema.parse({
        summary: '对齐口播转写',
        commands: alignment.commands,
      });
      if (!alignment.roughCutMedia || !alignment.roughCutCommands) {
        editor.propose(transcript, { requireReview: true });
        if (alignment.roughCutWarning)
          editor.log.add('system', { kind: 'text', text: alignment.roughCutWarning });
        return;
      }
      const rough = alignment.roughCutMedia;
      const ingested = await ingestGeneratedMedia(repo.directory, before, rough.media, rough.asset);
      try {
        check();
        // 入库去重可能复用另一个素材 ID，修改卡必须引用实际登记项。
        const aligned = alignment.commands.find((command) => command.type === 'add_take');
        const alignedWordEnd =
          aligned?.take.payload.kind === 'narration'
            ? (aligned.take.payload.words.at(-1)?.endTick ?? 0)
            : 0;
        // 原规划仅检查旧候选；当前新增的完整对齐版本也要保留全部词锚。
        const commands = alignment.roughCutCommands
          .filter(
            (command) =>
              command.type !== 'trim_clip' ||
              command.range.endTick - command.range.startTick >= alignedWordEnd,
          )
          .map((command) =>
            command.type === 'add_take' && command.take.payload.kind === 'narration'
              ? {
                  ...command,
                  take: {
                    ...command.take,
                    payload: { ...command.take.payload, assetId: ingested.asset.id },
                  },
                }
              : command,
          );
        const proposal = EditProposalSchema.parse({ summary: '去除口播长静音', commands });
        editor.domain.propose(
          WorkDocumentSchema.parse(editor.domain.apply(before, ingested.commands)),
          proposal,
        );
        // 只登记供预览使用的派生录音，两种版本的时间轴改动都留在待审卡。
        editor.command(ingested.commands);
        editor.propose(transcript, { requireReview: true });
        editor.propose(proposal, { requireReview: true });
      } catch (error) {
        if (!repo.work.assets.some((asset) => asset.location.path === ingested.asset.location.path))
          ingested.discard?.();
        throw error;
      }
    });
  }
  private async searchMedia(
    current: OpenWork,
    req: Extract<DesktopRequest, { type: 'invoke_plugin_media_search' }>,
  ) {
    const signal = AbortSignal.any([current.media.signal, this.shutdown.signal]);
    const items = await this.pluginHost.searchMedia(req.pluginId, req.query, signal);
    this.assertOpen(current, signal);
    const results = items
      .filter((item) => !req.mediaKind || item.kind === req.mediaKind)
      .slice(0, req.limit ?? 8);
    const titles = results.map(({ title }) =>
      this.pluginHost
        .redactSecrets(title)
        .replace(/[\r\n]+/g, ' ')
        .slice(0, 160),
    );
    current.editor.log.add('system', {
      kind: 'text',
      text: results.length
        ? '素材搜索返回 ' + results.length + ' 项：' + titles.join('、')
        : '没有找到匹配的素材',
    });
  }
  private generateMedia(
    current: OpenWork,
    req: Extract<DesktopRequest, { type: 'invoke_plugin_generate_media' }>,
  ) {
    const { editor, queue } = current;
    const { repo } = editor;
    // 当前生成插件是图片槽位，参数由插件设置提供。
    if ((req.mediaKind && req.mediaKind !== 'image') || Object.keys(req.params ?? {}).length)
      throw new Error('当前生成插件仅支持图片，请在插件设置中配置生成参数');
    const assertTargetCanGenerate = () => {
      if (!req.clipId) return;
      const targetTrack = repo.work.tracks.find((track) =>
        track.clips.some((clip) => clip.id === req.clipId),
      );
      const target = targetTrack?.clips.find((clip) => clip.id === req.clipId);
      if (!target) throw new Error('找不到目标片段');
      if (targetTrack?.kind === 'audio' || targetTrack?.kind === 'voice')
        throw new Error('生成图片需要目标画面片段');
      if (target.locks.locked || target.locks.elementIds.length > 0)
        throw new Error('目标片段已定稿');
    };
    assertTargetCanGenerate();
    queue.enqueue({ title: '生成媒体素材', kind: 'generate' }, async (signal) => {
      // 任务排队期间也可能定稿，真正调用生成插件前以当前作品复核。
      assertTargetCanGenerate();
      const media = await this.pluginHost.generateMedia(req.pluginId, req.prompt, signal);
      await this.sequence(async () => {
        this.assertOpen(current, signal);
        const work = repo.work;
        const ingested = await ingestGeneratedMedia(repo.directory, work, media);
        try {
          this.assertOpen(current, signal);
          if (repo.work !== work) throw new Error('素材登记期间作品已修改，请重试');
          const proposal = EditProposalSchema.parse({
            summary: req.clipId ? '添加生成素材候选' : '将生成素材加入时间轴',
            commands: this.generatedMediaCommands(editor, ingested.asset, req.clipId),
          });
          const withAsset = WorkDocumentSchema.parse(editor.domain.apply(work, ingested.commands));
          editor.domain.propose(withAsset, proposal);
          editor.command(ingested.commands);
          editor.propose(proposal, { requireReview: true });
          this.prepareVideoProxy(current, ingested.asset);
        } catch (error) {
          if (
            !repo.work.assets.some((asset) => asset.location.path === ingested.asset.location.path)
          )
            ingested.discard?.();
          throw error;
        }
      });
    });
  }
  private generatedMediaCommands(
    editor: WorkEditor,
    asset: AssetRecord,
    clipId?: string,
  ): ProposedCommand[] {
    const { work } = editor.repo;
    const trackKind = mediaTrackKind(asset.kind);
    if (!trackKind) throw new Error('生成素材类型不可入轨');
    const track = work.tracks.find((item) =>
      clipId ? item.clips.some((clip) => clip.id === clipId) : item.kind === trackKind,
    );
    if (clipId && (!track || track.kind === 'audio' || track.kind === 'voice'))
      throw new Error('生成图片需要目标画面片段');
    const startTick = track
      ? editor.domain
          .resolve(work)
          .clips.reduce(
            (end, clip) => (clip.trackId === track.id ? Math.max(end, clip.range.endTick) : end),
            0,
          )
      : 0;
    const clip = createMediaClip(asset, '生成素材', startTick, randomUUID(), randomUUID());
    const take = clip.takes[0];
    if (clipId && take) return [{ type: 'add_take', clipId, take }];
    if (track) return [{ type: 'add_clip', trackId: track.id, clip }];
    const trackId = randomUUID();
    return [
      { type: 'add_track', track: { id: trackId, kind: trackKind, title: '生成素材' } },
      { type: 'add_clip', trackId, clip },
    ];
  }
  private sequence(action: () => Promise<void>) {
    const result = this.lifecycle.then(action);
    this.lifecycle = result.catch(() => {});
    return result;
  }
  /** 此通道仅由已授权的工作台主帧调用，传入值只能在当前正式清单中按 ID 命中。 */
  async readAsset(raw: unknown) {
    const id = IdSchema.parse(raw);
    await this.lifecycle;
    const repo = this.current?.editor.repo;
    if (!repo || this.closed) throw new Error('请先打开作品');
    const asset = repo.work.assets.find((item) => item.id === id);
    if (!asset) throw new Error('素材未登记');
    const { mimeType, bytes } = await readAssetBytes(repo.directory, asset);
    if (
      this.closed ||
      this.current?.editor.repo !== repo ||
      !repo.work.assets.some((a) => a.id === id && a.sha256 === asset.sha256)
    )
      throw new Error('读取期间作品或素材登记已变更');
    return { mimeType, bytes: new Uint8Array(bytes) };
  }
  /** 仅编译并返回当前正式作品或试看投影中实际引用的自定义画面纯 JS 源码。 */
  async readCustomScene(raw: unknown): Promise<string> {
    const scenePath = validateCustomScenePath(IdSchema.parse(raw));
    await this.lifecycle;
    const editor = this.current?.editor;
    if (!editor || this.closed) throw new Error('请先打开作品');
    const view = editor.view();
    let runtime: 'svg' | 'canvas2d' | 'three' | undefined;
    for (const track of view.work.tracks) {
      for (const clip of track.clips) {
        for (const take of clip.takes) {
          if (take.payload.kind === 'custom_scene' && take.payload.path === scenePath) {
            runtime = take.payload.runtime ?? 'svg';
            break;
          }
        }
        if (runtime) break;
      }
      if (runtime) break;
    }
    if (!runtime) throw new Error('自定义画面未在当前作品中引用：' + scenePath);
    return loadCompiledCustomScene(editor.repo.directory, scenePath, runtime);
  }
  /** 读取当前作品或试看投影中实际引用的自定义画面原始源码文本（保留注释与 TS 类型）。 */
  async readCustomSceneSource(raw: unknown): Promise<string> {
    const scenePath = validateCustomScenePath(IdSchema.parse(raw));
    await this.lifecycle;
    const editor = this.current?.editor;
    if (!editor || this.closed) throw new Error('请先打开作品');
    const view = editor.view();
    const referenced = view.work.tracks.some((track) =>
      track.clips.some((clip) =>
        clip.takes.some(
          (take) => take.payload.kind === 'custom_scene' && take.payload.path === scenePath,
        ),
      ),
    );
    if (!referenced) throw new Error('自定义画面未在当前作品中引用：' + scenePath);
    return loadRawCustomScene(editor.repo.directory, scenePath);
  }
  /** 校验并原子保存当前作品正式引用的自定义画面源码，禁止改写暂存区或已定稿锁定片段。 */
  async saveCustomSceneSource(rawPath: unknown, rawSource: unknown): Promise<void> {
    const scenePath = PublishedScenePathSchema.parse(IdSchema.parse(rawPath));
    if (typeof rawSource !== 'string') throw new Error('自定义画面源码必须是字符串');
    await this.lifecycle;
    const editor = this.current?.editor;
    if (!editor || this.closed) throw new Error('请先打开作品');
    const work = editor.repo.work;
    let runtime: 'svg' | 'canvas2d' | 'three' | undefined;
    for (const track of work.tracks) {
      for (const clip of track.clips) {
        const matched = clip.takes.find(
          (take) => take.payload.kind === 'custom_scene' && take.payload.path === scenePath,
        );
        if (!matched) continue;
        if (clip.locks.locked) throw new Error('引用该画面的片段已定稿锁定，请先解锁再编辑源码');
        if (!runtime && matched.payload.kind === 'custom_scene') {
          runtime = matched.payload.runtime ?? 'svg';
        }
      }
    }
    if (!runtime) throw new Error('自定义画面未在当前正式作品中引用：' + scenePath);
    // 先完整通过语法转译、静态安全门禁与沙箱编译验证，再经临时文件原子替换落盘。
    transpileCustomSceneSource(rawSource, scenePath, runtime);
    const full = workPath(editor.repo.directory, scenePath);
    writeFileAtomic(full, rawSource);
    this.broadcast();
  }
  /** 导出前只读预检：检查素材缺失/指纹、授权状态、自定义画面编译与关键帧排版。 */
  async preflightExport(raw?: unknown) {
    const aspectRatios =
      raw === undefined ? undefined : AspectRatioSchema.array().min(1).parse(raw);
    await this.lifecycle;
    const repo = this.current?.editor.repo;
    if (!repo || this.closed) throw new Error('请先打开作品');
    return runExportPreflight(
      repo.work,
      repo.directory,
      aspectRatios ?? [repo.work.aspectRatio],
      this.shutdown.signal,
    );
  }
  /** 系统只读枚举随工作台退出取消；路径绝不由 renderer 提供。 */
  async listCaptureWindows() {
    this.shutdown.signal.throwIfAborted();
    return (this.options.captureRunner ?? nativeCaptureRunner).list(this.shutdown.signal);
  }
  /** 对当前正式作品按 ID 查找，缺少旁车时返回空事件文档。 */
  async readCaptureEvents(raw: unknown) {
    const id = IdSchema.parse(raw);
    await this.lifecycle;
    const repo = this.current?.editor.repo;
    if (!repo || this.closed) throw new Error('请先打开作品');
    const asset = repo.work.assets.find((a) => a.id === id);
    if (!asset) throw new Error('素材未登记');
    const events = await registeredCaptureEvents(repo.directory, asset);
    if (
      this.closed ||
      this.current?.editor.repo !== repo ||
      !repo.work.assets.some(
        (a) =>
          a.id === id &&
          a.sha256 === asset.sha256 &&
          a.location.path === asset.location.path &&
          a.location.kind === asset.location.kind,
      )
    )
      throw new Error('读取期间作品或素材登记已变更');
    return events;
  }
  async dispatch(raw: unknown) {
    const req = DesktopRequestSchema.parse(raw);
    if (this.closed) throw new Error('工作台已关闭');
    if (req.type === 'create_work' || req.type === 'open_work')
      return this.sequence(() => this.open(req));
    if (req.type === 'close_work')
      return this.sequence(async () => {
        if (this.course.activeEpisodeId) this.course.setActiveEpisode(null);
        try {
          await this.detach();
        } finally {
          this.broadcast();
        }
      });
    if (req.type === 'create_course' || req.type === 'open_course')
      return this.sequence(() => this.openCourse(req));
    if (req.type === 'close_course')
      return this.sequence(async () => {
        const hadOpenEpisode = this.course.activeEpisodeId !== null;
        this.course.closeCourse();
        try {
          if (hadOpenEpisode) await this.detach();
        } finally {
          this.broadcast();
        }
      });
    if (req.type === 'open_course_episode')
      return this.sequence(() =>
        this.open(
          { type: 'open_work', directory: this.course.resolveEpisodeDirectory(req.episodeId) },
          { id: req.episodeId, seekToTick: req.seekToTick },
        ),
      );
    if (req.type === 'apply_course_style')
      return this.sequence(async () => {
        const episodeId = req.episodeId ?? this.course.activeEpisodeId ?? undefined;
        const editor = this.current?.editor;
        if (
          episodeId &&
          editor &&
          this.course.resolveEpisodeDirectory(episodeId) === editor.repo.directory
        ) {
          if (editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
          this.course.applyStyleToEpisode(episodeId, editor.repo, (work) => editor.edit(work));
        } else {
          this.course.applyStyleToEpisode(episodeId);
          this.broadcast();
        }
      });
    // 等待选择器、媒体探测或系统配音时持有当前作品的生命周期，切换作品须等操作收尾。
    if (
      req.type === 'import_asset' ||
      req.type === 'generate_tts' ||
      req.type === 'trim_capture_idles'
    )
      return this.sequence(async () => {
        const current = this.current;
        if (!current) throw new Error('请先打开作品');
        const { editor } = current;
        if (editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
        if (req.type === 'trim_capture_idles') return trimCaptureIdles(editor, req.clipId);
        if (req.type === 'generate_tts') {
          if (
            req.profileId !== undefined ||
            req.speed !== undefined ||
            req.retimeStrategy !== undefined ||
            req.keepPreviousTake !== undefined
          )
            throw new Error('配音配置档和排时选项尚未接通');
          const pluginSynth = this.options.ttsSynthesizer
            ? undefined
            : this.pluginHost.activeSpeechSynthesizer(this.shutdown.signal);
          const voiceKey =
            req.voice ?? (pluginSynth ? this.pluginHost.activeSpeechCacheKey() : undefined);
          return generateNarration(
            editor,
            req.clipId,
            voiceKey,
            this.options.ttsSynthesizer ?? pluginSynth,
          );
        }
        if (!req.filePath && !this.options.chooseAssetFile)
          throw new Error('素材文件选择器尚未接通');
        const path = req.filePath ?? (await this.options.chooseAssetFile?.());
        if (path) {
          const work = editor.repo.work;
          const { asset, commands } = await ingestAsset(editor.repo.directory, work, path, req);
          this.assertOpen(current, this.shutdown.signal);
          if (editor.repo.work !== work) throw new Error('导入期间作品已修改，请重试');
          editor.command(commands);
          this.prepareVideoProxy(current, asset);
        }
      });
    if (req.type === 'reset_session')
      return this.sequence(async () => {
        const current = this.current;
        if (!current) throw new Error('请先打开作品');
        await current.acp.close();
        current.editor.log.clearSavedSession();
        if (req.clearHistory) current.editor.log.clearMessages();
        current.acp = this.makeHost(current.editor, current.queue);
        this.hydrateAndWarmup(current);
        this.broadcast();
      });
    if (
      req.type === 'create_conversation' ||
      req.type === 'select_conversation' ||
      req.type === 'delete_conversation'
    )
      return this.sequence(async () => {
        const current = this.current;
        if (!current) throw new Error('请先打开作品');
        const prevActive = current.editor.log.state.activeConversationId;
        if (req.type === 'create_conversation') {
          await current.acp.close();
          current.editor.log.createConversation();
        } else if (req.type === 'select_conversation') {
          if (req.conversationId === prevActive) return;
          await current.acp.close();
          current.editor.log.selectConversation(req.conversationId);
        } else {
          const deletingActive = req.conversationId === prevActive;
          if (deletingActive) await current.acp.close();
          current.editor.log.deleteConversation(req.conversationId);
          if (!deletingActive) {
            this.broadcast();
            return;
          }
        }
        current.acp = this.makeHost(current.editor, current.queue);
        this.hydrateAndWarmup(current);
        this.broadcast();
      });
    if (req.type === 'configure_plugin')
      return this.sequence(async () => {
        const prevTools = this.pluginHost
          .listAgentTools()
          .map((t) => t.name)
          .join(',');
        const nextPlugins = this.pluginHost.mergeSettings(req.pluginId, req.enabled, req.settings);
        this.writeConfig({ ...this.preferences, plugins: nextPlugins });
        this.pluginHost.reload(nextPlugins);
        const nextTools = this.pluginHost
          .listAgentTools()
          .map((t) => t.name)
          .join(',');
        // 若插件工具集合变化且已有打开作品，重建会话使新工具即刻挂载到内置 stdio 桥。
        if (this.current && prevTools !== nextTools) {
          const opened = this.current;
          await opened.acp.close();
          opened.acp = this.makeHost(opened.editor, opened.queue);
          this.hydrateAndWarmup(opened);
        }
        this.broadcast();
      });
    if (req.type === 'cancel_prompt') {
      await this.current?.acp.cancelPrompt();
      return;
    }
    if (req.type === 'set_preferred_agent')
      return this.sequence(async () => {
        const current = this.current;
        await current?.acp.close();
        try {
          this.writeConfig({ ...this.preferences, preferredAgent: req.preferredAgent });
        } finally {
          // 偏好落盘失败时仍可按旧偏好重连；作品、消息和待审卡继续使用原编辑器。
          if (current) {
            current.acp = this.makeHost(current.editor, current.queue);
            if (current.editor.log.state.connection.status === 'failed')
              current.editor.log.connect({ status: 'disconnected' });
            this.hydrateAndWarmup(current);
          }
          this.broadcast();
        }
      });
    await this.lifecycle;
    if (this.closed) throw new Error('工作台已关闭');
    switch (req.type) {
      // 契约先行，接通执行前拒绝新请求，避免设置或素材操作显示成功却未生效。
      case 'save_speech_profile':
      case 'delete_speech_profile':
      case 'set_active_speech_profile':
      case 'insert_bgm_preset':
      case 'save_recorded_voice':
        throw new Error('音频工作台请求尚未接通：' + req.type);
      case 'create_course_episode':
        this.course.createEpisode(req);
        this.broadcast();
        return;
      case 'save_course_style_template':
        this.course.saveStyleFromEpisode(req.episodeId);
        this.broadcast();
        return;
      case 'scan_course_provenance':
        this.course.scanProvenance();
        this.broadcast();
        return;
      case 'remove_recent_course':
        this.writeConfig({
          ...this.preferences,
          recentCourses: this.preferences.recentCourses.filter((r) => r.path !== req.path),
        });
        this.broadcast();
        return;
      case 'set_ffmpeg_path': {
        const path = req.path?.trim();
        if (req.path !== null && (!path || path.includes('\u0000')))
          throw new Error('请输入有效的 FFmpeg 路径');
        const next = { ...this.preferences };
        if (path) next.ffmpegPath = path;
        else delete next.ffmpegPath;
        this.writeConfig(next);
        this.broadcast();
        return;
      }
    }
    if (req.type === 'set_ui_theme') {
      this.writeConfig({ ...this.preferences, uiTheme: req.uiTheme });
      this.broadcast();
      return;
    }
    if (req.type === 'set_agent_permission_mode') {
      this.writeConfig({ ...this.preferences, agentPermissionMode: req.mode });
      this.broadcast();
      return;
    }
    if (req.type === 'refresh_agent_catalog') {
      const targets = req.agent
        ? [req.agent]
        : this.detectedAgents.length > 0
          ? this.detectedAgents
          : this.preferences.preferredAgent
            ? [this.preferences.preferredAgent]
            : [];
      await this.probeMissingCatalogs(targets, true);
      return;
    }
    if (req.type === 'remove_recent_work') {
      this.writeConfig({
        ...this.preferences,
        recentWorks: this.preferences.recentWorks.filter((r) => r.path !== req.path),
      });
      this.broadcast();
      return;
    }
    const current = this.current;
    if (!current) throw new Error('请先打开作品');
    if (req.type === 'cancel_capture') return current.capture.cancel();
    if (current.editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
    const { editor, queue } = current,
      repo = editor.repo;
    switch (req.type) {
      case 'start_capture':
        return current.capture.start(req);
      case 'retake_capture':
        return current.capture.retake();
      case 'stop_capture':
        return current.capture.stop(req.autoCursor, req.autoZoom);
      case 'command':
        return editor.command(req.command);
      case 'commands':
        return editor.command(req.commands);
      case 'undo':
      case 'redo':
        return editor.history(req.type);
      case 'create_snapshot':
        current.snapshots.unshift(repo.saveSnapshot(req.label));
        this.broadcast();
        return;
      case 'restore_snapshot':
        return editor.edit(repo.readSnapshot(req.snapshotId));
      case 'review_card':
        return editor.review(req.cardId, req.action);
      case 'tune_card':
        return editor.tune(req.cardId, req.paramId, req.value);
      case 'cancel_job':
        return queue.cancel(req.jobId);
      case 'apply_silent_pacing':
        return editor.command(buildSilentPacingCommands(repo.work, req.cpm));
      case 'align_voice_asr':
        return this.alignVoice(current, req);
      case 'export_subtitles':
        exportSubtitles(repo.work, repo.directory, req.format, req.outputPath, {
          bilingual: req.bilingual,
        });
        return;
      case 'auto_reflow_portrait': {
        const { commands, warnings } = planPortraitReflow(repo.work, {
          ...(req.clipIds && { clipIds: req.clipIds }),
          ...(req.defaultFit && { defaultFit: req.defaultFit }),
        });
        const previous = current.portraitWarnings;
        current.portraitWarnings = warnings;
        try {
          if (commands.length) editor.command(commands);
          else this.broadcast();
        } catch (error) {
          current.portraitWarnings = previous;
          throw error;
        }
        return;
      }
      case 'invoke_plugin_media_search':
        return this.searchMedia(current, req);
      case 'invoke_plugin_generate_media':
        return this.generateMedia(current, req);
      case 'insert_scene_template': {
        const before = repo.work;
        const track = before.tracks.find((t) =>
          req.trackId ? t.id === req.trackId : t.kind === 'main',
        );
        if (!track) throw new Error('找不到目标轨道');
        const { meta, code, defaultProps } = buildSceneTemplate(req.templateId);
        // 以调用方落点为起点。若轨道已变化，顺延到本轨首个能容纳整段的空位。
        let startTick = req.startTick;
        const occupied = editor.domain
          .resolve(before)
          .clips.filter((c) => c.trackId === track.id)
          .sort((a, b) => a.range.startTick - b.range.startTick);
        for (const { range } of occupied) {
          if (startTick + meta.durationTicks <= range.startTick) break;
          startTick = Math.max(startTick, range.endTick);
        }
        const id = randomUUID();
        const relativePath = 'scenes/' + meta.id + '-' + id.slice(0, 13) + '.ts';
        const fullPath = workPath(repo.directory, relativePath);
        transpileCustomSceneSource(code, relativePath, meta.runtime);
        const clip = ClipSchema.parse({
          id,
          title: meta.label,
          range: { startTick, endTick: startTick + meta.durationTicks },
          activeTakeId: 'original',
          takes: [
            {
              id: 'original',
              label: meta.label,
              payload: {
                kind: 'custom_scene',
                path: relativePath,
                runtime: meta.runtime,
                props: defaultProps,
              },
            },
          ],
        });
        let created = false;
        try {
          editor.command([{ type: 'add_clip', trackId: track.id, clip }], () => {
            mkdirSync(dirname(fullPath), { recursive: true });
            createFileAtomic(fullPath, code);
            created = true;
          });
        } catch (error) {
          // 清单提交失败时移除本次新文件；提交成功后的撤销保留源码，以供重做。
          if (created && repo.work === before) unlinkSync(workPath(repo.directory, relativePath));
          throw error;
        }
        return;
      }
      case 'insert_sfx': {
        const before = repo.work;
        const { meta, wav, durationTicks, sha256 } = synthesizeSfxPreset(req.sfxId);
        const existingTrack = req.trackId
          ? before.tracks.find((t) => t.id === req.trackId)
          : before.tracks.find((t) => t.kind === 'audio');
        if (req.trackId && (!existingTrack || existingTrack.kind !== 'audio')) {
          throw new Error('找不到目标音频轨道');
        }
        const trackId = existingTrack?.id ?? 'track-sfx-' + randomUUID().slice(0, 8);
        const commands: WorkCommand[] = [];
        if (!existingTrack) {
          commands.push({
            type: 'add_track',
            track: { id: trackId, kind: 'audio', title: '音效轨' },
          });
        }
        // 相同指纹的内置音效复用已登记素材，避免重复落盘多份一致 WAV。
        const existingAsset = before.assets.find(
          (asset) => asset.kind === 'audio' && asset.sha256 === sha256,
        );
        const assetId = existingAsset?.id ?? 'sfx-' + meta.id + '-' + sha256.slice(0, 8);
        const relativePath = 'assets/sfx-' + meta.id + '-' + sha256.slice(0, 8) + '.wav';
        let needsWrite = false;
        if (!existingAsset) {
          const asset = AssetRecordSchema.parse({
            id: assetId,
            kind: 'audio',
            sha256,
            durationTicks,
            location: { kind: 'archived', path: relativePath },
            licenseStatus: 'owned',
          });
          commands.push({ type: 'register_asset', asset });
          needsWrite = true;
        }
        let startTick = req.startTick;
        if (existingTrack) {
          const occupied = editor.domain
            .resolve(before)
            .clips.filter((c) => c.trackId === existingTrack.id)
            .sort((a, b) => a.range.startTick - b.range.startTick);
          for (const { range } of occupied) {
            if (startTick + durationTicks <= range.startTick) break;
            startTick = Math.max(startTick, range.endTick);
          }
        }
        const clip = ClipSchema.parse({
          id: randomUUID(),
          title: '音效 · ' + meta.label,
          range: { startTick, endTick: startTick + durationTicks },
          activeTakeId: 'original',
          takes: [
            {
              id: 'original',
              label: meta.label,
              payload: { kind: 'media', assetId, stream: 'audio' },
            },
          ],
        });
        commands.push({ type: 'add_clip', trackId, clip });
        const fullPath = workPath(repo.directory, relativePath);
        let written = false;
        try {
          editor.command(commands, () => {
            if (!needsWrite) return;
            mkdirSync(dirname(fullPath), { recursive: true });
            createFileAtomic(fullPath, wav);
            written = true;
          });
        } catch (error) {
          if (written && repo.work === before) unlinkSync(fullPath);
          throw error;
        }
        return;
      }
      case 'start_export': {
        const run = this.options.exportWork;
        if (!run) throw new Error('导出编码器尚未接通');
        const snapshot = repo.saveSnapshot('导出 ' + repo.work.metadata.title);
        current.snapshots.unshift(snapshot);
        const work = repo.work,
          preset = req.preset ?? this.preferences.defaultExportPreset;
        const ffmpegPath = this.preferences.ffmpegPath ?? null;
        queue.enqueue(
          { title: '导出 ' + work.metadata.title, kind: 'export', snapshotId: snapshot.id },
          (signal, progress) =>
            run(work, preset, req.outputPath, signal, progress, repo.directory, { ffmpegPath }),
          (path) => path,
        );
        return;
      }
      case 'send_prompt':
        if (editor.log.state.connection.status === 'failed')
          current.acp = this.makeHost(editor, queue);
        return current.acp.prompt(req.text, req.selection);
      case 'permission_response':
        return current.acp.respondPermission(req.requestId, req.optionId);
      case 'clarification_response':
        return current.acp.interactions.respondClarification(req.requestId, req.answers);
      case 'set_session_config': {
        const targetAgent = req.agent;
        const active = this.effectiveAgent();
        const switching =
          Boolean(targetAgent) &&
          (!active || agentCacheKey(targetAgent as PreferredAgent) !== agentCacheKey(active));
        if (targetAgent && switching) {
          // 跨通道点选模型时：先乐观更新目标通道缓存，再原子切通道，后台预热会自动应用该模型。
          const key = agentCacheKey(targetAgent);
          const cached = this.agentCache.configs[key];
          if (cached?.length) {
            const updated = cached.map((item) =>
              item.id === req.id && item.options.some((o) => o.id === req.value)
                ? { ...item, value: req.value, options: [...item.options] }
                : { ...item, options: [...item.options] },
            );
            this.saveAgentConfigs(targetAgent, updated);
          }
          await this.dispatch({ type: 'set_preferred_agent', preferredAgent: targetAgent });
          return;
        }
        return current.acp.configure(req.id, req.value);
      }
    }
  }
  close() {
    this.closed = true;
    this.shutdown.abort();
    this.pluginHost.dispose();
    return this.sequence(async () => {
      try {
        await this.detach();
      } finally {
        this.course.closeCourse();
        this.broadcast();
      }
    });
  }
}

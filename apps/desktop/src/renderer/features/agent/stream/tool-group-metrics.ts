import type { ToolWorkEntry } from './timeline-types';

export interface ToolMetrics {
  exportCount: number;
  exportFirst: number;
  exportVideo: boolean;
  exportSubs: boolean;
  autoEditLabel?: string;
  autoEditFirst: number;
  voiceCount: number;
  voiceFirst: number;
  voiceAlign: boolean;
  sceneTitles: string[];
  sceneTitleSet: Set<string>;
  sceneCalls: number;
  sceneFirst: number;
  audioPkg: boolean;
  audioPkgFirst: number;
  effectCount: number;
  effectFirst: number;
  timelineEditCount: number;
  timelineFirst: number;
  narrationText: boolean;
  narrationTextFirst: number;
  previewVideo: boolean;
  previewCheck: boolean;
  previewFirst: number;
  preflight: boolean;
  preflightFirst: number;
  guideCount: number;
  guideFirst: number;
  outlineOrAsset: boolean;
  clipCount: number;
  workReadFirst: number;
  searchCount: number;
  searchFirst: number;
  otherReads: number;
  otherReadFirst: number;
  otherOps: number;
  otherOpFirst: number;
}

const AUTO_EDIT_LABELS: Record<string, string> = {
  'propose_auto_edit.vlog_montage': '完成了 Vlog 踩点剪辑',
  'propose_auto_edit.talking_head_cut': '完成了口播精剪',
  'propose_auto_edit.storyboard_draft': '生成了全片分镜粗剪',
  'propose_auto_edit.portrait_reflow': '完成了 9:16 竖屏重排',
  'propose_auto_edit.trim_capture_idles': '裁剪了录屏停顿',
  'propose_auto_edit.silent_pacing': '排好了字幕节奏',
};

const SCENE_TOOLS = new Set([
  'propose_custom_scene',
  'propose_scene.primitive',
  'propose_scene.template',
  'propose_scene.refresh_templates',
  'add_media.plugin',
  'add_media.generate',
]);
const WORK_OUTLINE_TOOLS = new Set([
  'get_work_outline',
  'get_work_outline.assets',
  'inspect_asset',
  'inspect_asset.frames',
]);
const CLIP_READ_TOOLS = new Set(['inspect_clip', 'inspect_clip.source', 'inspect_clip.provenance']);
const SEARCH_TOOLS = new Set(['search_assets', 'search_media_library', 'search_stock_media']);
const EXPORT_TOOLS = new Set([
  'export.video',
  'export.subtitles',
  'export.cover',
  'export.publish_text',
]);

function firstOf(current: number, index: number): number {
  return current === -1 ? index : current;
}

function emptyMetrics(): ToolMetrics {
  return {
    exportCount: 0,
    exportFirst: -1,
    exportVideo: false,
    exportSubs: false,
    autoEditFirst: -1,
    voiceCount: 0,
    voiceFirst: -1,
    voiceAlign: false,
    sceneTitles: [],
    sceneTitleSet: new Set(),
    sceneCalls: 0,
    sceneFirst: -1,
    audioPkg: false,
    audioPkgFirst: -1,
    effectCount: 0,
    effectFirst: -1,
    timelineEditCount: 0,
    timelineFirst: -1,
    narrationText: false,
    narrationTextFirst: -1,
    previewVideo: false,
    previewCheck: false,
    previewFirst: -1,
    preflight: false,
    preflightFirst: -1,
    guideCount: 0,
    guideFirst: -1,
    outlineOrAsset: false,
    clipCount: 0,
    workReadFirst: -1,
    searchCount: 0,
    searchFirst: -1,
    otherReads: 0,
    otherReadFirst: -1,
    otherOps: 0,
    otherOpFirst: -1,
  };
}

function recordExportOrVoice(m: ToolMetrics, t: ToolWorkEntry, i: number): boolean {
  if (EXPORT_TOOLS.has(t.toolKey)) {
    if (t.toolKey === 'export.video') m.exportVideo = true;
    if (t.toolKey === 'export.subtitles') m.exportSubs = true;
    m.exportCount++;
    m.exportFirst = firstOf(m.exportFirst, i);
    return true;
  }
  const autoLabel = AUTO_EDIT_LABELS[t.toolKey];
  if (autoLabel) {
    m.autoEditLabel = autoLabel;
    m.autoEditFirst = firstOf(m.autoEditFirst, i);
    return true;
  }
  if (t.toolKey === 'propose_narration.synthesize' || t.toolKey === 'propose_narration.align') {
    if (t.toolKey === 'propose_narration.synthesize') m.voiceCount++;
    else m.voiceAlign = true;
    m.voiceFirst = firstOf(m.voiceFirst, i);
    return true;
  }
  return false;
}

function recordSceneOrEdit(m: ToolMetrics, t: ToolWorkEntry, i: number): boolean {
  if (SCENE_TOOLS.has(t.toolKey)) {
    m.sceneCalls++;
    m.sceneFirst = firstOf(m.sceneFirst, i);
    if (t.targetName && !m.sceneTitleSet.has(t.targetName)) {
      m.sceneTitleSet.add(t.targetName);
      m.sceneTitles.push(t.targetName);
    }
    return true;
  }
  if (t.toolKey === 'propose_auto_edit.audio_package') {
    m.audioPkg = true;
    m.audioPkgFirst = firstOf(m.audioPkgFirst, i);
    return true;
  }
  if (t.toolKey === 'propose_timeline_edit.effect') {
    m.effectCount++;
    m.effectFirst = firstOf(m.effectFirst, i);
    return true;
  }
  if (t.toolKey === 'propose_timeline_edit') {
    m.timelineEditCount++;
    m.timelineFirst = firstOf(m.timelineFirst, i);
    return true;
  }
  if (t.toolKey === 'propose_narration.text') {
    m.narrationText = true;
    m.narrationTextFirst = firstOf(m.narrationTextFirst, i);
    return true;
  }
  return false;
}

function recordFallbackIcon(m: ToolMetrics, t: ToolWorkEntry, i: number): void {
  if (t.icon === 'read') {
    m.otherReads++;
    m.otherReadFirst = firstOf(m.otherReadFirst, i);
  } else if (t.icon === 'frame') {
    m.previewCheck = true;
    m.previewFirst = firstOf(m.previewFirst, i);
  } else if (t.icon === 'propose' || t.icon === 'edit') {
    m.timelineEditCount++;
    m.timelineFirst = firstOf(m.timelineFirst, i);
  } else {
    m.otherOps++;
    m.otherOpFirst = firstOf(m.otherOpFirst, i);
  }
}

function recordInspectTool(m: ToolMetrics, t: ToolWorkEntry, i: number): void {
  if (
    t.toolKey === 'preview.video' ||
    t.toolKey === 'preview.frames' ||
    t.toolKey === 'preview.storyboard'
  ) {
    if (t.toolKey === 'preview.video') m.previewVideo = true;
    else m.previewCheck = true;
    m.previewFirst = firstOf(m.previewFirst, i);
    return;
  }
  if (t.toolKey === 'export.preflight') {
    m.preflight = true;
    m.preflightFirst = firstOf(m.preflightFirst, i);
    return;
  }
  if (t.toolKey === 'read_skill') {
    m.guideCount++;
    m.guideFirst = firstOf(m.guideFirst, i);
    return;
  }
  if (WORK_OUTLINE_TOOLS.has(t.toolKey)) {
    m.outlineOrAsset = true;
    m.workReadFirst = firstOf(m.workReadFirst, i);
    return;
  }
  if (CLIP_READ_TOOLS.has(t.toolKey)) {
    m.clipCount++;
    m.workReadFirst = firstOf(m.workReadFirst, i);
    return;
  }
  if (SEARCH_TOOLS.has(t.toolKey) || t.icon === 'search') {
    m.searchCount++;
    m.searchFirst = firstOf(m.searchFirst, i);
    return;
  }
  recordFallbackIcon(m, t, i);
}

/** 汇总单批工具调用中成功条目的阶段计数与去重幕名。 */
export function collectToolMetrics(tools: readonly ToolWorkEntry[]): ToolMetrics {
  const m = emptyMetrics();
  tools.forEach((t, i) => {
    if (t.failed) return;
    if (recordExportOrVoice(m, t, i) || recordSceneOrEdit(m, t, i)) return;
    recordInspectTool(m, t, i);
  });
  return m;
}

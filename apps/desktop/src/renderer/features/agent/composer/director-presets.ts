import {
  MAX_PROMPT_REFERENCES,
  type AssetRecord,
  type BgmPresetId,
  type PromptReference,
  type VisualThemePresetId,
  type WorkbenchSnapshot,
  type WorkSubtitleStyle,
} from '@linetest/contracts';
import { activeTake } from '../../../shared/model';

interface DirectorStyle {
  label: string;
  visualThemePreset?: VisualThemePresetId;
  subtitleStyle?: WorkSubtitleStyle;
  bgmPreset?: BgmPresetId;
  aspectRatio?: '9:16';
  direction?: string;
}

/** 风格随消息写入会话，变更预设时须保留历史前缀。 */
export const DIRECTOR_STYLE_PRESETS = [
  {
    label: '清新旅行 Vlog',
    bgmPreset: 'coastal_breeze',
    direction: '通透调色、轻快踩点、片名和地点邮戳',
  },
  {
    label: '电影感短片',
    subtitleStyle: 'cinema',
    direction: '电影调色、宽银幕黑边、章节卡、节奏舒缓',
  },
  {
    label: '口播干货',
    subtitleStyle: 'kinetic_bold',
    direction: '去掉气口和口误，用口播粗字突出关键词，要点逐条亮出',
  },
  {
    label: '纸稿知识讲解',
    visualThemePreset: 'draft_paper',
    subtitleStyle: 'cinema',
    bgmPreset: 'minimal_focus',
    direction: '用影院字幕突出关键词',
  },
  {
    label: '深空科技科普',
    visualThemePreset: 'cyber_dark',
    subtitleStyle: 'cinema',
    bgmPreset: 'cosmic_pad',
    direction: '用影院字幕突出关键词',
  },
  {
    label: '9:16 竖屏短视频',
    aspectRatio: '9:16',
    subtitleStyle: 'kinetic_bold',
    direction: '按竖屏安全区构图，前三秒用强钩子切入，用口播粗字突出关键词',
  },
] as const satisfies readonly DirectorStyle[];

export type DirectorStylePreset = (typeof DIRECTOR_STYLE_PRESETS)[number];

// 历史消息按完整前缀匹配，旧版字段和键序必须原样保留。
const DISPLAY_STYLES = [
  ...DIRECTOR_STYLE_PRESETS,
  {
    label: '口播干货',
    subtitleStyle: 'kinetic_bold',
    direction: '去掉气口和口误，用口播粗字逐词高亮，要点逐条亮出',
  },
  {
    label: '9:16 竖屏短视频',
    aspectRatio: '9:16',
    subtitleStyle: 'kinetic_bold',
    direction: '按竖屏安全区构图，前三秒用强钩子切入，用口播粗字逐词高亮',
  },
  {
    label: '口播干货',
    subtitleStyle: 'cinema',
    direction: '去掉气口和口误，关键词弹出，要点逐条亮出',
  },
  {
    label: '9:16 竖屏短视频',
    aspectRatio: '9:16',
    subtitleStyle: 'cinema',
    direction: '按竖屏安全区构图，前三秒用强钩子切入，用影院字幕突出关键词',
  },
  {
    label: '工程蓝图拆解',
    visualThemePreset: 'blueprint',
    bgmPreset: 'tech_pulse',
    direction: '用代码与架构原语拆解讲解步骤',
  },
] satisfies readonly DirectorStyle[];

function styleHeader(style: DirectorStyle): string {
  return `[成片风格] ${JSON.stringify(style)}\n\n`;
}

/** 仅组装发送文本，空草稿不能单独发送风格。 */
export function formatDirectorPrompt(text: string, style?: DirectorStylePreset): string {
  const request = text.trim();
  return request && style ? styleHeader(style) + request : request;
}

/** 会话记录保留发送原文，聊天气泡用风格名称呈现本面板添加的上下文，并去掉旧版存入记录的插话标记。 */
export function displayDirectorPrompt(raw: string): string {
  const text = raw.replace(/^\[插话\] /, '');
  for (const style of DISPLAY_STYLES) {
    const header = styleHeader(style);
    if (text.startsWith(header)) return `风格：${style.label}\n\n${text.slice(header.length)}`;
  }
  return text;
}

export const PACKAGE_CAPTURE_PROMPT =
  '帮我把刚导入的录屏包装成一段节奏紧凑的演示视频：剪掉多余的静止等待，加上重点放大、清晰标注和自然转场，最后帮我看一遍画面有没有遮挡。';

type Work = Exclude<WorkbenchSnapshot['view'], { status: 'empty' }>['work'];

export function isDirectorWorkEmpty(work: Work): boolean {
  return !work.tracks.some(
    (track) => (track.kind === 'main' || track.kind === 'voice') && track.clips.length > 0,
  );
}

interface AssetSuggestion {
  prompt: string;
  references: PromptReference[];
}

/** 仅按本作品的素材快照推荐。排队、分析或补转写期间返回空列表，避免过早把口播判为 Vlog。 */
export function getAssetSuggestions(
  assets: readonly AssetRecord[],
  analysis: WorkbenchSnapshot['assetAnalysis'],
): AssetSuggestion[] {
  const media = assets.filter(({ kind }) => kind === 'audio' || kind === 'video');
  if (
    media.some(({ id }) => {
      const state = analysis[id];
      return (
        state?.status === 'queued' ||
        state?.status === 'running' ||
        state?.transcriptStatus === 'transcribing'
      );
    })
  )
    return [];

  const videos = media.filter(({ kind }) => kind === 'video');
  const spoken = videos.filter(({ id }) => {
    const state = analysis[id];
    return state?.transcriptStatus === 'done' && state.segmentCount >= 3;
  });
  const captures = videos.filter(
    ({ location }) => location.kind === 'archived' && location.path.startsWith('assets/captures/'),
  );
  const suggestions: AssetSuggestion[] = [];
  function add(prompt: string, related: AssetRecord[]) {
    suggestions.push({
      prompt,
      references: related
        .slice(0, MAX_PROMPT_REFERENCES)
        .map(({ id }) => ({ kind: 'asset', assetId: id })),
    });
  }
  if (spoken.length) add('把这段口播剪干净，去掉气口和口误。', spoken);
  if (videos.length >= 2 && spoken.length < videos.length / 2)
    add('把这些素材剪成一条 30 秒左右的 Vlog，配上合适的音乐。', videos);
  if (captures.length) add(PACKAGE_CAPTURE_PROMPT, captures);
  if (!suggestions.length) add('先看看这些素材，告诉我能剪成什么样的片子。', media);
  return suggestions;
}

/** 从正式作品的采用版本判断下一步，避免按未采用的候选重复配音。 */
export function getDirectorSuggestions(work: Work): { label: string; prompt: string }[] {
  const hasUnvoiced = work.tracks.some(
    (track) =>
      track.kind === 'voice' &&
      track.clips.some((clip) => {
        const payload = activeTake(clip)?.payload;
        return payload?.kind === 'narration' && payload.text.trim() && !payload.assetId;
      }),
  );
  const hasAudio = work.tracks.some((track) => track.kind === 'audio' && track.clips.length);
  const mainCount = work.tracks.reduce(
    (count, track) => (track.kind === 'main' ? count + track.clips.length : count),
    0,
  );
  const suggestions = [];
  if (hasUnvoiced) {
    suggestions.push({
      label: '配音对齐画面',
      prompt:
        '帮我把还没配音的旁白全部配好语音，让画面节奏跟着声音自动对齐，已配好的和定稿的部分保持不变。',
    });
  }
  if (mainCount && !hasAudio) {
    suggestions.push({ label: '配上底乐', prompt: '配一段合适的底乐，人声出来时自动压低。' });
  }
  if (mainCount >= 3 && !work.transitions.length) {
    suggestions.push({ label: '添加转场', prompt: '给段落之间加上自然的转场。' });
  }
  if (work.aspectRatio === '16:9') {
    suggestions.push({ label: '出竖屏版', prompt: '再出一个 9:16 竖屏版本。' });
  }
  // 留出最后一个位置给全片检查。
  return [
    ...suggestions.slice(0, 2),
    { label: '整体检查', prompt: '从头到尾检查一遍画面和声音，有问题直接改。' },
  ];
}

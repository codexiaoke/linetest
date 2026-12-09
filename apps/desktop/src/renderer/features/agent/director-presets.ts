import type { BgmPresetId, VisualThemePresetId, WorkbenchSnapshot } from '@linetest/contracts';
import { activeTake } from '../../shared/model';

interface DirectorStyle {
  label: string;
  visualThemePreset?: VisualThemePresetId;
  subtitleStyle?: 'cinema';
  bgmPreset?: BgmPresetId;
  aspectRatio?: '9:16';
  direction?: string;
}

/** 作为单轮发送上下文的成片偏好，实际更改仍由宿主审查。 */
export const DIRECTOR_STYLE_PRESETS = [
  {
    label: '深空科技科普',
    visualThemePreset: 'cyber_dark',
    subtitleStyle: 'cinema',
    bgmPreset: 'cosmic_pad',
    direction: '用影院字幕突出关键词',
  },
  {
    label: '纸稿知识讲解',
    visualThemePreset: 'draft_paper',
    subtitleStyle: 'cinema',
    bgmPreset: 'minimal_focus',
    direction: '用影院字幕突出关键词',
  },
  {
    label: '工程蓝图拆解',
    visualThemePreset: 'blueprint',
    bgmPreset: 'tech_pulse',
    direction: '用代码与架构原语拆解讲解步骤',
  },
  {
    label: '9:16 竖屏短视频',
    aspectRatio: '9:16',
    subtitleStyle: 'cinema',
    direction: '按竖屏安全区构图，前三秒用强钩子切入，用影院字幕突出关键词',
  },
] as const satisfies readonly DirectorStyle[];

export type DirectorStylePreset = (typeof DIRECTOR_STYLE_PRESETS)[number];

function styleHeader(style: DirectorStylePreset): string {
  return `[成片风格] ${JSON.stringify(style)}\n\n`;
}

/** 仅组装发送文本，空草稿不能单独发送风格。 */
export function formatDirectorPrompt(text: string, style?: DirectorStylePreset): string {
  const request = text.trim();
  return request && style ? styleHeader(style) + request : request;
}

/** 会话记录保留发送原文，聊天气泡用风格名称呈现本面板添加的上下文。 */
export function displayDirectorPrompt(text: string): string {
  for (const style of DIRECTOR_STYLE_PRESETS) {
    const header = styleHeader(style);
    if (text.startsWith(header)) return `风格：${style.label}\n\n${text.slice(header.length)}`;
  }
  return text;
}

export const PACKAGE_CAPTURE_PROMPT =
  '请包装作品里已导入的录屏演示。先检查素材和时间轴，把尚未入轨的演示素材排入主画。对有采集事件的录屏提议剪掉静止等待，保留操作过程和结果，再补充必要的局部放大、标注和转场，并抽帧检查。';

type Work = Exclude<WorkbenchSnapshot['view'], { status: 'empty' }>['work'];

export function isDirectorWorkEmpty(work: Work): boolean {
  return !work.tracks.some(
    (track) => (track.kind === 'main' || track.kind === 'voice') && track.clips.length > 0,
  );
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
  const hasMain = work.tracks.some((track) => track.kind === 'main' && track.clips.length);
  const suggestions = [];
  if (hasUnvoiced) {
    suggestions.push({
      label: '全片批量配音并对齐画面',
      prompt: '请为全片尚未配音的旁白批量合成语音，并同步主画。保留现有配音和定稿内容。',
    });
  }
  if (!hasAudio) {
    suggestions.push({
      label: '铺设氛围底乐与转场微音效',
      prompt: '请为全片铺设贴合风格的循环底乐，在必要的转场点加入微音效，混音时给旁白留出空间。',
    });
  }
  if (hasMain) {
    suggestions.push({
      label: '全片抽帧视觉质检并优化',
      prompt: '请沿全片抽帧检查文字截断、遮挡、字号和安全区，并为发现的问题提出优化修改卡。',
    });
  }
  if (work.aspectRatio === '16:9') {
    suggestions.push({
      label: '一键适配 9:16 竖屏',
      prompt: '请将全片适配 9:16 竖屏，重排主体、字幕和标注，再抽帧检查并指出需手动复核的片段。',
    });
  }
  return suggestions;
}

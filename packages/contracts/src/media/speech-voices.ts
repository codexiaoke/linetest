import type { SpeechDriverKind } from './speech.js';

/** 设置页与导演摘要共用的内置音色，ID 仅在所属驱动内匹配。 */
export interface VoicePreset {
  readonly id: string;
  readonly label: string;
}

/** 未提供固定音色的驱动不登记，避免为自定义或本地模型音色猜测名称。 */
export const SPEECH_VOICE_PRESETS: Partial<Record<SpeechDriverKind, readonly VoicePreset[]>> = {
  dashscope_cosyvoice: [
    { id: 'longxiaochun', label: '龙小淳（知性女声）' },
    { id: 'longwan', label: '龙婉（温柔女声）' },
    { id: 'longcheng', label: '龙橙（阳光男声）' },
    { id: 'longshu', label: '龙书（沉稳讲解）' },
  ],
  minimax_tts: [
    { id: 'Chinese_casual_instructor_nv1', label: '轻松讲解（男 · 推荐）' },
    { id: 'male-qn-daxuesheng-jingpin', label: '青年大学生 · 精品（自然聊天）' },
    { id: 'male-qn-jingying-jingpin', label: '精英青年 · 精品（干练科技）' },
    { id: 'Chinese (Mandarin)_Sincere_Adult', label: '真诚青年（男 · 带温度）' },
    { id: 'Chinese (Mandarin)_Unrestrained_Young_Man', label: '不羁青年（男 · 强反转感）' },
    { id: 'Chinese (Mandarin)_Radio_Host', label: '电台男主播（纪录片叙事）' },
    { id: 'Chinese (Mandarin)_Gentleman', label: '温润男声（磁性耐听）' },
    { id: 'Chinese (Mandarin)_Reliable_Executive', label: '沉稳高管（商业深度）' },
    { id: 'Chinese (Mandarin)_Warm_Bestie', label: '温暖闺蜜（女 · 亲切口语）' },
    { id: 'Chinese (Mandarin)_Wise_Women', label: '阅历姐姐（女 · 知性解说）' },
    { id: 'female-yujie-jingpin', label: '御姐 · 精品（女 · 利落气场）' },
    { id: 'Chinese (Mandarin)_Crisp_Girl', label: '清脆少女（女 · 明快轻科普）' },
  ],
  openai_compat: [
    { id: 'alloy', label: 'Alloy' },
    { id: 'nova', label: 'Nova' },
    { id: 'shimmer', label: 'Shimmer' },
    { id: 'echo', label: 'Echo' },
    { id: 'onyx', label: 'Onyx' },
  ],
  azure_speech: [
    { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓（女）' },
    { id: 'zh-CN-YunxiNeural', label: '云希（男）' },
    { id: 'zh-CN-XiaoyiNeural', label: '晓伊（亲切）' },
  ],
  google_tts: [
    { id: 'cmn-CN-Wavenet-A', label: '普通话女声 A' },
    { id: 'cmn-CN-Wavenet-B', label: '普通话男声 B' },
    { id: 'en-US-Neural2-F', label: '美式英文 F' },
  ],
};

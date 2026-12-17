import type { SpeechProfileSummary } from '@linetest/contracts';

const BASIC_MINIMAX_VOICES = new Set([
  'male-qn-qingse',
  'female-shaonv',
  'male-qn-jingying',
  'male-qn-badao',
  'female-yujie',
  'male-qn-daxuesheng',
]);

const MINIMAX_PACING =
  'speak_narration 可逐句传 emotion（curious / surprised / urgent / fearful / warning / angry / happy / excited / sad / calm）' +
  '和 speed。科普、解读、短视频建议 1.12 ~ 1.22，避免全程 1.0 平读。';
const MINIMAX_VOICES =
  '当前档默认使用早期基础音色，语调偏平。若用户未锁定具体音色 ID，建议在 speak_narration 按题材显式传 voice：' +
  'Chinese_casual_instructor_nv1（轻松男讲解）、Chinese (Mandarin)_Unrestrained_Young_Man（强反转男声）、' +
  'male-qn-jingying-jingpin（干练科技男声）、Chinese (Mandarin)_Sincere_Adult（真诚温暖男声）、' +
  'Chinese (Mandarin)_Wise_Women（知性女解说）、Chinese (Mandarin)_Crisp_Girl（明快女科普）。';

/** 只用公开摘要选择固定文案，提示中不回显任何配置值。 */
export function buildSpeechEngineHint(
  engine: { configured: boolean },
  activeProfile: SpeechProfileSummary | undefined,
): string | undefined {
  if (!engine.configured || !activeProfile?.configured) return undefined;
  switch (activeProfile.driver) {
    case 'minimax_tts': {
      const voice = activeProfile.voice?.trim();
      return !voice || BASIC_MINIMAX_VOICES.has(voice)
        ? MINIMAX_PACING + MINIMAX_VOICES
        : MINIMAX_PACING;
    }
    case 'doubao_tts':
    case 'elevenlabs_tts':
    case 'dashscope_cosyvoice':
    case 'azure_speech':
    case 'openai_compat':
    case 'fish_audio':
      return 'speak_narration 可逐句调节 speed，科普、短视频建议 1.1 ~ 1.2，保持紧凑明快。按驱动支持情况选用 emotion 和 voice。';
    default:
      return undefined;
  }
}

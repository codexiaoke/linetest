import { VOICE_INPUT_SAMPLE_RATE, type VoiceInput } from '@linetest/contracts';
import { joinNarrationPcm, narrationPcm } from '../../../infra/media/wav.js';
import type { SpeechRecognitionService } from './speech-recognition.js';
export { cleanVoiceRecordings, withVoiceWav } from './voice-wav.js';

/** 录音和授权必须指向按下时同一端点。既不自动改走云端，也不把录音当成作品素材。 */
export function prepareVoiceInput(input: VoiceInput, recognition: SpeechRecognitionService) {
  const { driver, configured, voiceCloud } = recognition.summary();
  const local = driver !== 'openai_plugin' && configured;
  if (local && input.cloud) throw new Error('识别服务已更换，请重新录音');
  if (!local) {
    if (!voiceCloud) throw new Error('请先配置语音识别');
    if (input.cloud?.endpointId !== voiceCloud.endpointId)
      throw new Error('识别服务已更换，请重新录音');
    if (!voiceCloud.allowed && !input.cloud.consent)
      throw new Error('请先允许将这段录音发送给识别服务');
  }
  const pcm = narrationPcm(Buffer.from(input.bytes));
  if (pcm.channels !== 1 || pcm.sampleRate !== VOICE_INPUT_SAMPLE_RATE)
    throw new Error('语音指令需要 16 kHz 单声道录音');
  return { bytes: joinNarrationPcm([pcm]), durationTicks: pcm.durationTicks, local };
}

export { availableAudioTrack, type AudioTrackQuery } from './audio/audio-track-planning.js';
export { bgmPresetBeatTicks, synthesizeBgmPreset } from './audio/bgm-synth.js';
export { synthesizeSfxPreset } from './audio/sfx-synth.js';
export {
  VOICE_RECORDING_PLACEHOLDER,
  alignVoiceClipWithAsr,
  type AlignVoiceClipOptions,
} from './recognition/asr-align.js';
export { transcriptToNarrationWords } from './recognition/asr-protocol.js';
export {
  recognitionPrivacy,
  resolveSavedSpeechRecognitionConfig,
} from './recognition/speech-recognition-config.js';
export {
  SpeechRecognitionService,
  type SpeechRecognitionDependencies,
} from './recognition/speech-recognition.js';
export {
  MAX_VOICE_BYTES,
  VOICE_EXTRACT_PREFIX,
  VideoWithoutAudioError,
  extractVideoVoice,
  prepareVoiceExtract,
  type ExtractVideoVoiceOptions,
} from './recognition/voice-extract.js';
export { cleanVoiceRecordings, prepareVoiceInput } from './recognition/voice-input.js';
export { summarizeSpeechProfile, type SpeechGatewayDependencies } from './tts/speech-gateway.js';
export {
  SpeechService,
  withSavedSpeechProfile,
  withoutSpeechProfile,
} from './tts/speech-service.js';
export {
  archiveNarrationDraft,
  assertNarrationAnchorsPreserved,
  batchSynthesizeNarrationDraft,
  draftNarrationTargets,
  narrationCommands,
  narrationSettingsHash,
  readNarrationDraft,
  retimeNarration,
  synthesizeNarrationDraft,
  withNarrationDrafts,
  type GenerateNarrationOptions,
  type RetimeNarrationOptions,
  type TtsSynthesizer,
} from './tts/tts-service.js';

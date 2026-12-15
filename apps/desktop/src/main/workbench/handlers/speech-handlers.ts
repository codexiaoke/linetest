import {
  resolveSavedSpeechRecognitionConfig,
  withoutSpeechProfile,
  withSavedSpeechProfile,
} from '../../domains/speech/index.js';
import type { HostRequest, OpenWork, WorkbenchHostContext } from '../types.js';
import {
  refreshSpeechPlans,
  saveRecordedVoice,
  saveSpeechRecognitionConfig,
} from '../voice-align.js';

type CancelVoiceInputReq = Extract<HostRequest, { type: 'cancel_voice_input' }>;
type SaveSpeechProfileReq = Extract<HostRequest, { type: 'save_speech_profile' }>;
type DeleteSpeechProfileReq = Extract<HostRequest, { type: 'delete_speech_profile' }>;
type SetActiveSpeechProfileReq = Extract<HostRequest, { type: 'set_active_speech_profile' }>;
type SaveSpeechRecognitionReq = Extract<HostRequest, { type: 'save_speech_recognition' }>;
type SaveRecordedVoiceReq = Extract<HostRequest, { type: 'save_recorded_voice' }>;

export const speechLifecycleHandlers = {
  cancel_voice_input: (ctx: WorkbenchHostContext, req: CancelVoiceInputReq) => {
    if (ctx.voiceInput?.requestId === req.requestId) ctx.voiceInput.cancel.abort();
  },
};

export const speechAppHandlers = {
  save_speech_profile: (ctx: WorkbenchHostContext, req: SaveSpeechProfileReq) => {
    const saved = withSavedSpeechProfile(ctx.preferences, req.profile, req.preserveSecret === true);
    ctx.writeConfig(saved.config);
    if (saved.profile.driver === 'mcp_speech') ctx.speech.disposeMcpClient();
    refreshSpeechPlans(ctx);
  },
  delete_speech_profile: (ctx: WorkbenchHostContext, req: DeleteSpeechProfileReq) => {
    const { config, deleted } = withoutSpeechProfile(ctx.preferences, req.profileId);
    ctx.writeConfig(config);
    if (deleted?.driver === 'mcp_speech') ctx.speech.disposeMcpClient();
    refreshSpeechPlans(ctx);
  },
  set_active_speech_profile: (ctx: WorkbenchHostContext, req: SetActiveSpeechProfileReq) => {
    const next = { ...ctx.preferences };
    next.activeSpeechProfileId =
      req.profileId === null ? null : ctx.speech.requireProfile(req.profileId).id;
    ctx.writeConfig(next);
    refreshSpeechPlans(ctx);
  },
  save_speech_recognition: (ctx: WorkbenchHostContext, req: SaveSpeechRecognitionReq) => {
    const previous = ctx.preferences.speechRecognition;
    const next = resolveSavedSpeechRecognitionConfig(previous, req.config, (text) =>
      ctx.pluginHost.redactSecrets(text),
    );
    saveSpeechRecognitionConfig(ctx, next, req.cloud && { enabled: true, settings: req.cloud });
  },
  revoke_voice_cloud_consent: (ctx: WorkbenchHostContext) => {
    const next = { ...ctx.preferences };
    delete next.voiceCloudConsent;
    ctx.writeConfig(next);
    ctx.broadcast();
  },
  test_speech_recognition: async (ctx: WorkbenchHostContext) => {
    await ctx.speechRecognition.testConnection();
  },
};

export const speechWorkHandlers = {
  save_recorded_voice: (ctx: WorkbenchHostContext, current: OpenWork, req: SaveRecordedVoiceReq) =>
    saveRecordedVoice(ctx, current, req),
};

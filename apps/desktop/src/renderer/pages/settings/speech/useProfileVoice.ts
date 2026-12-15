import { useState } from 'react';
import type {
  SpeechDriverKind,
  SpeechProfileSummary,
  WorkbenchSnapshot,
} from '@linetest/contracts';
import { SPEECH_DRIVERS } from './speech-driver-catalog';

function defaultVoiceFor(driver: SpeechDriverKind): string {
  const meta = SPEECH_DRIVERS[driver];
  return 'defaultVoice' in meta && meta.defaultVoice ? meta.defaultVoice : '';
}

/** 切换模型时重置不通用的音色，手填的配置名和编辑中的旧档名称不被覆盖。 */
export function useProfileVoice({
  profile,
  initialModelId,
  models,
  initialDriver,
}: {
  profile: SpeechProfileSummary | undefined;
  initialModelId: string | undefined;
  models: WorkbenchSnapshot['localModels']['installed'];
  initialDriver: SpeechDriverKind;
}) {
  const [driver, setDriver] = useState(profile?.driver ?? initialDriver);
  const [modelId, setModelId] = useState(initialModel(profile, initialModelId, models));
  const model = models.find((item) => item.id === modelId);
  const offline = driver === 'local_model';
  const meta = SPEECH_DRIVERS[driver];
  const [customName, setName] = useState(profile?.name);
  const [customVoice, setVoice] = useState(profile?.voice);
  const presets = 'voicePresets' in meta ? meta.voicePresets : undefined;
  const local = offline ? model : undefined;

  function chooseModel(id: string) {
    setModelId(id);
    setVoice(undefined);
  }

  function changeDriver(next: SpeechDriverKind) {
    setDriver(next);
    setVoice(undefined);
  }

  return {
    driver,
    model,
    offline,
    chooseModel,
    changeDriver,
    setName,
    setVoice,
    name: customName ?? local?.name ?? meta.defaultName,
    voice: customVoice ?? defaultModelVoice(local) ?? defaultVoiceFor(driver),
    voicePresets: local?.speakers ?? presets,
    placeholder: meta.voicePlaceholder,
  };
}

function defaultModelVoice(
  model: WorkbenchSnapshot['localModels']['installed'][number] | undefined,
) {
  return model?.speakers[0]?.id;
}

function initialModel(
  profile: SpeechProfileSummary | undefined,
  initialModelId: string | undefined,
  models: WorkbenchSnapshot['localModels']['installed'],
) {
  return profile ? profile.localModelId : (initialModelId ?? models[0]?.id);
}

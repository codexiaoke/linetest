import { createContext } from 'react';
import type { DesktopBridgeApi } from '@linetest/contracts';

type AudioPreviewApi = Pick<DesktopBridgeApi, 'previewSpeechProfile' | 'previewAudioPreset'>;

/** 供设置页语音试听与音频抽屉内置底乐/微音效试听复用的窄桥包装，不依赖当前是否打开作品。 */
export class AudioPreviewBridge {
  constructor(private readonly api: AudioPreviewApi) {}

  get canPreviewSpeech(): boolean {
    return Boolean(this.api.previewSpeechProfile);
  }

  get canPreviewPreset(): boolean {
    return Boolean(this.api.previewAudioPreset);
  }

  previewSpeechProfile(
    profileId: string,
    sampleText?: string,
  ): Promise<{ mimeType: 'audio/wav'; bytes: Uint8Array }> | undefined {
    return this.api.previewSpeechProfile?.(profileId, sampleText);
  }

  previewAudioPreset(
    kind: 'sfx' | 'bgm',
    presetId: string,
  ): Promise<{ mimeType: 'audio/wav'; bytes: Uint8Array }> | undefined {
    return this.api.previewAudioPreset?.(kind, presetId);
  }
}

export const AudioPreviewBridgeContext = createContext<AudioPreviewBridge | undefined>(undefined);

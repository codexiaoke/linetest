import type { Track } from '@linetest/contracts';

/** 大纲与 set_audio 沿用同一底乐标记，普通音轨上的录音和音效不随底乐清空。 */
export function isMusicClip(track: Track, clipId: string) {
  return (
    track.kind === 'audio' &&
    (clipId.startsWith('bgm-') || track.id === 'bgm' || /^(BGM|背景音乐|底乐)$/iu.test(track.title))
  );
}

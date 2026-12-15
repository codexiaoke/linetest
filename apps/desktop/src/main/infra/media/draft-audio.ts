const narrationDraftId = /^tts-draft-(?:[a-f0-9-]{36}-)?[a-f0-9]{64}$/u;
const pendingNarrationId = /^tts-draft-[a-f0-9-]{36}-([a-f0-9]{64})$/u;

/** 判定素材 ID 是否属于待审配音暂存草稿。 */
export const isDraftNarrationAsset = (id: string) => narrationDraftId.test(id);

/** 待审原声抽取暂存草稿 ID 匹配规则。 */
export const voiceExtractDraftId = /^voice-extract-draft-[a-f0-9-]{36}-([a-f0-9]{64})$/u;

/** 待审底乐/音效打包草稿 ID 匹配规则。 */
export const audioPackageDraftId = /^audio-package-draft-[a-f0-9-]{36}-([a-f0-9]{64})$/u;

/** 路径由宿主受控的录音标识派生，旧版正式素材 ID 不会指向暂存区。 */
export function pendingAudioPath(id: string) {
  if (pendingNarrationId.test(id) || voiceExtractDraftId.test(id))
    return `.linetest/pending-audio/${id}.wav`;
  if (audioPackageDraftId.test(id)) return `assets/generated/${id}.wav`;
}

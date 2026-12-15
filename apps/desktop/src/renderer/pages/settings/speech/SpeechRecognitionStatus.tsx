import type { SpeechRecognitionDriver, SpeechRecognitionSummary } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { Badge, Button } from '../../../shared/ui';
import f from '../SettingsForms.module.css';
import s from '../SettingsPage.module.css';

/** 本机服务独立发布，安装方法统一通过系统浏览器打开。 */
export const ASR_REFERENCE_REPO_URL = 'https://github.com/codexiaoke/linetest-asr-mcp';

/** 识别卡片头部配置状态徽标。 */
export function RecognitionStatusBadge({
  dirty,
  configured,
}: {
  dirty: boolean;
  configured: boolean;
}) {
  if (dirty) return <Badge>待保存</Badge>;
  return (
    <Badge tone={configured ? 'success' : 'default'}>{configured ? '已配置' : '未配置'}</Badge>
  );
}

function RecognitionTestFeedback({
  dirty,
  testing,
  driver,
  testState,
}: {
  dirty: boolean;
  testing: boolean;
  driver: SpeechRecognitionDriver;
  testState: SpeechRecognitionSummary['testState'];
}) {
  if (dirty) return null;
  if (testing) {
    if (driver !== 'mcp') return null;
    return (
      <p role="status" className={s.cardDesc}>
        首次启动可能需要加载模型，请稍候。
      </p>
    );
  }
  if (testState.status === 'error') {
    return (
      <p role="alert" className={f.recognitionError}>
        {testState.message}
      </p>
    );
  }
  if (testState.status === 'ok') {
    return (
      <p role="status" className={f.savedHint}>
        {testState.message}
      </p>
    );
  }
  return null;
}

/** 识别表单底部操作行与连接测试反馈提示。 */
export function RecognitionFormFooter({
  dirty,
  saved,
  keyCleared,
  testing,
  disabled,
  driver,
  testState,
  onTest,
}: {
  dirty: boolean;
  saved: 'saved' | 'hadKey' | undefined;
  keyCleared: boolean;
  testing: boolean;
  disabled: boolean;
  driver: SpeechRecognitionDriver;
  testState: SpeechRecognitionSummary['testState'];
  onTest: () => void;
}) {
  return (
    <>
      <div className={f.formActions}>
        {dirty && <span className={s.cardDesc}>保存后可测试连接</span>}
        {!dirty && saved && (
          <span role="status" className={keyCleared ? f.recognitionError : f.savedHint}>
            {keyCleared ? '已保存。服务地址变了，请重新填写 Key' : '已保存'}
          </span>
        )}
        <Button variant="subtle" disabled={dirty || disabled} onClick={onTest}>
          {testing ? '测试中…' : '测试连接'}
        </Button>
        <Button type="submit" variant="primary" disabled={disabled}>
          保存
        </Button>
      </div>
      <RecognitionTestFeedback
        dirty={dirty}
        testing={testing}
        driver={driver}
        testState={testState}
      />
    </>
  );
}

/** 对导演说话的隐私说明与长期云端授权撤销入口。 */
export function VoiceCloudConsentCard({
  voiceCloud,
  send,
}: {
  voiceCloud: SpeechRecognitionSummary['voiceCloud'];
  send: Send;
}) {
  return (
    <section className={s.card}>
      <strong>对导演说话</strong>
      <p className={s.cardDesc}>
        按上面选的方式识别。录音不会存进作品，识别完立即删除。用云端识别时，发送前会先问你。
      </p>
      {voiceCloud?.allowed && (
        <div className={f.inlineItems}>
          <p className={s.cardDesc}>
            已允许 {voiceCloud.origin} 识别语音指令。素材转写仍需逐个确认。
          </p>
          <Button variant="subtle" onClick={() => send({ type: 'revoke_voice_cloud_consent' })}>
            关闭长期授权
          </Button>
        </div>
      )}
    </section>
  );
}

/** 云端模式下的本机免费识别方案推荐卡片。 */
export function LocalAsrRecommendation({ onOpenInstall }: { onOpenInstall: () => void }) {
  return (
    <aside className={s.card} aria-labelledby="asr-recommend-heading">
      <strong id="asr-recommend-heading">想完全不上传？</strong>
      <p className={s.cardDesc}>
        可以在自己电脑上运行免费的中文识别服务，按说明装好后选「本机识别」。
      </p>
      <div className={f.inlineItems}>
        <Button variant="subtle" onClick={onOpenInstall}>
          查看安装方法
        </Button>
      </div>
    </aside>
  );
}

import { Button, Dialog, modelBytes, type Send, type SpeechModel } from '../local-model-ui';
import s from './LocalModelLibrary.module.css';

/** 只有明确确认才请求首次下载。协议由上游发布，不把读取工具的许可当成权重授权。 */
export function LocalModelLicenseDialog({
  model,
  send,
  close,
}: {
  model: SpeechModel;
  send: Send;
  close: () => void;
}) {
  function accept() {
    // 宿主派发直到安装结束才返回，不能让确认框挡住进度和暂停按钮。
    close();
    void send({ type: 'download_local_model', modelId: model.id, acceptedLicense: true });
  }
  return (
    <Dialog title="确认模型使用协议" close={close}>
      <div className={s.confirm}>
        <strong>
          {model.name} · 约 {modelBytes(model.estimatedBytes)}
        </strong>
        <p>
          模型权重由上游开源社区发布，Linetest
          仅提供读取适配。请阅读上游仓库的模型许可，确认允许你的用途后再下载。
        </p>
        <Button
          className={s.url}
          onClick={() => send({ type: 'open_external_url', url: model.upstreamRepoUrl })}
        >
          {model.upstreamRepoUrl}
        </Button>
        {model.supportsCloning && <p>仅克隆本人或已获得明确授权的声音。</p>}
        <div className={s.actions}>
          <Button
            onClick={() =>
              send({
                type: 'open_external_url',
                url:
                  model.licenseSpdx === 'MIT'
                    ? 'https://opensource.org/license/mit'
                    : 'https://www.apache.org/licenses/LICENSE-2.0',
              })
            }
          >
            {model.licenseSpdx} 协议
          </Button>
          <Button onClick={close}>取消</Button>
          <Button variant="primary" onClick={accept}>
            同意协议并下载
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

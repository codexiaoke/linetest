import { useState } from 'react';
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
  const [pending, setPending] = useState(false);
  async function accept() {
    if (pending) return;
    setPending(true);
    try {
      if (await send({ type: 'download_local_model', modelId: model.id, acceptedLicense: true }))
        close();
    } finally {
      setPending(false);
    }
  }
  return (
    <Dialog title="确认模型使用协议" close={() => !pending && close()}>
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
        {model.architecture === 'sensevoice' && (
          <div>
            <p>Apache-2.0 适用于 ONNX 工具。SenseVoiceSmall 权重单独授权，使用前请阅读</p>
            <Button
              className={s.url}
              onClick={() =>
                send({
                  type: 'open_external_url',
                  url: 'https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE',
                })
              }
            >
              FunASR 模型许可协议
            </Button>
          </div>
        )}
        {model.supportsCloning && <p>仅克隆本人或已获得明确授权的声音。</p>}
        <div className={s.actions}>
          <Button
            onClick={() =>
              send({
                type: 'open_external_url',
                url: 'https://www.apache.org/licenses/LICENSE-2.0',
              })
            }
          >
            {model.licenseSpdx} 协议
          </Button>
          <Button disabled={pending} onClick={close}>
            取消
          </Button>
          <Button variant="primary" disabled={pending} onClick={accept}>
            同意协议并下载
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

import { useState } from 'react';
import type { LocalModelDownloadTask } from '@linetest/contracts';
import {
  Badge,
  Button,
  ProgressBar,
  modelBytes,
  userError,
  type Send,
  type SpeechModel,
} from '../local-model-ui';
import { LocalModelLicenseDialog } from './LocalModelLicenseDialog';
import s from './LocalModelLibrary.module.css';

const stages = {
  queued: '排队中',
  downloading: '下载中',
  verifying: '校验中',
  extracting: '解压中',
  paused: '已暂停',
};

/** 续传和重试只作用于宿主已经接受过协议的任务。 */
export function DownloadControls({
  model,
  task,
  send,
}: {
  model: SpeechModel;
  task: LocalModelDownloadTask | undefined;
  send: Send;
}) {
  const [confirm, setConfirm] = useState(false);
  const modelId = model.id;
  const resume = () => send({ type: 'download_local_model', modelId, acceptedLicense: true });
  if (model.importOnly)
    return (
      <div className={s.row}>
        <span className={s.note}>需从上游自行获取后导入本地目录</span>
        <Button
          variant="subtle"
          onClick={() =>
            send({ type: 'import_local_model_directory', capability: model.capability })
          }
        >
          导入本地目录…
        </Button>
      </div>
    );
  if (!task || task.status === 'cancelled')
    return (
      <>
        <Button variant="primary" onClick={() => setConfirm(true)}>
          获取模型
        </Button>
        {confirm && (
          <LocalModelLicenseDialog model={model} send={send} close={() => setConfirm(false)} />
        )}
      </>
    );
  // 下载完成与登记入库可能分两次推送，只认 installed 中的记录。
  if (task.status === 'completed') return <Badge>等待入库</Badge>;
  if (task.status === 'failed')
    return (
      <>
        <span role="alert" className={s.warning}>
          {userError(task.error, '下载失败，请检查网络和可用空间。')}
        </span>
        <Button variant="subtle" onClick={resume}>
          重试下载
        </Button>
      </>
    );
  const paused = task.status === 'paused';
  return (
    <div className={s.transfer}>
      <div className={s.head}>
        <span>
          {stages[task.status]}
          {paused && ' · 已保留'} {modelBytes(task.receivedBytes)} /{' '}
          {task.totalBytes ? modelBytes(task.totalBytes) : '总量未知'}
        </span>
        {!paused && task.speedBytesPerSec !== undefined && (
          <span>{modelBytes(task.speedBytesPerSec)}/s</span>
        )}
      </div>
      <ProgressBar
        label={model.name + ' 下载进度'}
        value={task.receivedBytes / (task.totalBytes ?? model.estimatedBytes)}
      />
      <div className={s.row}>
        {paused ? (
          <Button variant="subtle" onClick={resume}>
            继续下载
          </Button>
        ) : (
          <Button onClick={() => send({ type: 'pause_local_model_download', modelId })}>
            暂停
          </Button>
        )}
        <Button
          variant="danger"
          onClick={() => send({ type: 'cancel_local_model_download', modelId })}
        >
          取消
        </Button>
      </div>
    </div>
  );
}

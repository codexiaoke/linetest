import { useState } from 'react';
import type {
  LocalModelDownloadTask,
  PreflightComputeInfo,
  WorkbenchSnapshot,
} from '@linetest/contracts';
import {
  Badge,
  Button,
  Dialog,
  modelBytes,
  modelHardwareHint,
  type Send,
  type SpeechModel,
} from '../local-model-ui';
import { DownloadControls } from './DownloadControls';
import s from './LocalModelLibrary.module.css';

type Installed = WorkbenchSnapshot['localModels']['installed'][number];
interface InstalledProps {
  installed: Installed;
  current: boolean;
  available: boolean;
  disabled: boolean;
  onUse: (id: string) => void;
  send: Send;
}

function InstalledControls({
  installed,
  current,
  available,
  disabled,
  onUse,
  send,
}: InstalledProps) {
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState(false);
  const imported = installed.source === 'imported';
  async function remove() {
    setPending(true);
    try {
      if (await send({ type: 'delete_local_model', modelId: installed.id })) setConfirm(false);
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <div className={s.row}>
        <Badge tone={available ? 'success' : 'warning'}>
          {installed.architecture === 'qwen3_tts_mlx'
            ? '请通过本地 MCP 语音服务使用'
            : available
              ? '已就绪'
              : installed.verified
                ? '运行环境不可用'
                : '未通过校验'}
        </Badge>
        <Badge>{imported ? '本地导入' : '已下载'}</Badge>
        <span className={s.note}>{modelBytes(installed.sizeBytes)}</span>
      </div>
      <div className={s.row}>
        <Button
          variant="subtle"
          disabled={!available || current || disabled}
          onClick={() => onUse(installed.id)}
        >
          {current ? '当前使用' : '设为当前使用'}
        </Button>
        <Button variant="danger" disabled={disabled} onClick={() => setConfirm(true)}>
          移除
        </Button>
      </div>
      {confirm && (
        <Dialog title="移除模型" close={() => !pending && setConfirm(false)}>
          <div className={s.confirm}>
            <strong>{installed.name}</strong>
            <p>
              {imported
                ? '仅移除登记，不删原文件。'
                : '将从模型库删除模型文件，重新使用时需要再次下载。'}
              依赖它的配置将无法使用。
            </p>
            <div className={s.row}>
              <Button disabled={pending} onClick={() => setConfirm(false)}>
                取消
              </Button>
              <Button disabled={pending} variant="danger" onClick={remove}>
                确认移除
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}

function ModelDescription({
  model,
  installed,
  send,
}: {
  model: SpeechModel | undefined;
  installed: Installed | undefined;
  send: Send;
}) {
  return (
    <>
      {model ? (
        <p>
          {model.summary}
          {!installed && ' · 约 ' + modelBytes(model.estimatedBytes)}
        </p>
      ) : (
        <p>{installed?.supportsCloning ? '支持声音克隆' : '本地模型'}</p>
      )}
      {model && (
        <div className={s.row}>
          <Badge>
            {model.architecture === 'sensevoice'
              ? 'FunASR 模型许可'
              : model.architecture === 'zipvoice'
                ? 'CC BY-NC'
                : model.licenseSpdx}
          </Badge>
          <Button
            size="xs"
            onClick={() => send({ type: 'open_external_url', url: model.upstreamRepoUrl })}
          >
            查看上游仓库
          </Button>
        </div>
      )}
    </>
  );
}

/** 导入模型可能没有推荐条目，不能套用其他模型的许可、来源或下载地址。 */
export function LocalModelCard({
  model,
  installed,
  task,
  compute,
  runtimeAvailable,
  ...actions
}: Omit<InstalledProps, 'installed' | 'available'> & {
  model?: SpeechModel | undefined;
  installed?: Installed | undefined;
  task?: LocalModelDownloadTask | undefined;
  compute: PreflightComputeInfo | undefined;
  runtimeAvailable: boolean;
}) {
  const name = installed?.name ?? model?.name;
  const hint = model && modelHardwareHint(model, compute);
  const mlx = installed?.architecture === 'qwen3_tts_mlx';
  const available = Boolean(installed?.verified && !mlx && runtimeAvailable);
  return (
    <article className={s.card} data-current={actions.current} aria-label={name}>
      <div className={s.head}>
        <h4>{name}</h4>
        {hint && <Badge tone={hint === '推荐本机' ? 'accent' : 'default'}>{hint}</Badge>}
      </div>
      <ModelDescription model={model} installed={installed} send={actions.send} />
      {installed ? (
        <InstalledControls {...actions} installed={installed} available={available} />
      ) : (
        model && <DownloadControls model={model} task={task} send={actions.send} />
      )}
    </article>
  );
}

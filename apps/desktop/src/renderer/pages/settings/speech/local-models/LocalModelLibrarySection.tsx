import type {
  LocalModelCapability,
  PreflightComputeInfo,
  WorkbenchSnapshot,
} from '@linetest/contracts';
import { Button, LOCAL_SPEECH_CATALOG, type Send } from '../local-model-ui';
import { LocalModelCard } from './LocalModelCard';
import s from './LocalModelLibrary.module.css';

interface Props {
  capability: LocalModelCapability;
  localModels: WorkbenchSnapshot['localModels'];
  preflightCompute?: PreflightComputeInfo | undefined;
  currentId?: string | undefined;
  disabled: boolean;
  onUse: (id: string) => void;
  send: Send;
}

/** 已装模型与目录按 ID 合并，导入的独立模型也能选择和移除。 */
export function LocalModelLibrarySection({
  capability,
  localModels,
  preflightCompute,
  currentId,
  disabled,
  onUse,
  send,
}: Props) {
  const catalog = LOCAL_SPEECH_CATALOG.filter((item) => item.capability === capability);
  const installed = localModels.installed.filter((item) => item.capability === capability);
  const ids = new Set([...installed, ...catalog].map((item) => item.id));
  const title = capability === 'tts' ? '本地离线配音模型' : '本地离线识别模型';
  return (
    <section className={s.library} aria-label={title}>
      <div className={s.head}>
        <h3>{title}</h3>
        <Button
          variant="subtle"
          onClick={() => send({ type: 'import_local_model_directory', capability })}
        >
          导入本地模型目录…
        </Button>
      </div>
      <div>
        <div className={s.row}>
          <span className={s.path}>{localModels.modelsDirectory || '~/.linetest/models'}</span>
          <Button
            size="xs"
            title="迁移已下载模型到新目录"
            onClick={() => send({ type: 'choose_models_directory', migrateExisting: true })}
          >
            更改目录…
          </Button>
        </div>
        <p className={s.note}>
          更改目录会迁移已下载的模型。导入已有 ONNX {capability === 'tts' && '或 Qwen3-TTS '}
          目录时，不复制、不修改原文件。
        </p>
      </div>
      {!localModels.runtimeAvailable && (
        <p className={s.warning}>
          未检测到本地离线语音运行库。下载 ONNX 模型后，仍需安装含运行库的 Linetest 才能使用。
        </p>
      )}
      <div className={s.cards}>
        {Array.from(ids, (id) => (
          <LocalModelCard
            key={id}
            model={catalog.find((item) => item.id === id)}
            installed={installed.find((item) => item.id === id)}
            task={localModels.downloads.find((item) => item.modelId === id)}
            compute={preflightCompute}
            runtimeAvailable={localModels.runtimeAvailable}
            current={id === currentId}
            disabled={disabled}
            onUse={onUse}
            send={send}
          />
        ))}
      </div>
    </section>
  );
}

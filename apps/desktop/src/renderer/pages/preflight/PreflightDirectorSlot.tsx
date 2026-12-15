import type { WorkbenchSnapshot } from '@linetest/contracts';
import { AgentPanel } from '../../features/agent';
import type { Send } from '../../shared/model';
import { Button } from '../../shared/ui';
import s from './StudioPreflight.module.css';

/** 保持配置表单挂载，通道变为就绪时只更新操作栏，避免中途丢失输入。 */
export function PreflightDirectorSlot({
  snapshot,
  send,
  ready,
  onFinish,
}: {
  snapshot: WorkbenchSnapshot;
  send: Send;
  ready: boolean;
  onFinish: () => void;
}) {
  return (
    <>
      <div className={s.editor}>
        <AgentPanel mode="settings" snapshot={snapshot} send={send} />
      </div>
      <footer className={s.actions}>
        {ready && <strong role="status">AI 导演已就绪</strong>}
        <Button variant="subtle" size="md" onClick={onFinish}>
          先跳过，稍后再配
        </Button>
        {ready && (
          <Button variant="primary" size="md" onClick={onFinish}>
            进入创作空间
          </Button>
        )}
      </footer>
    </>
  );
}

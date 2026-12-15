import type { WorkbenchSnapshot } from '@linetest/contracts';
import { primitives as s } from '../../../shared/styles';
import { Badge, Button, Dialog, FieldLabel, TextArea, TextField } from '../../../shared/ui';
import { ProviderGlyph } from './ProviderGlyph';
import d from './AgentSettingsDetail.module.css';

/** 自定义 ACP 启动命令对话框，供模型选择器弹窗复用。 */
export function CustomAgentDialog({
  preferred,
  saving,
  onSubmit,
  onClose,
}: {
  preferred: WorkbenchSnapshot['preferredAgent'];
  saving: boolean;
  onSubmit: (data: FormData) => Promise<void>;
  onClose: () => void;
}) {
  return (
    <Dialog title="自定义智能体命令" close={onClose}>
      <form
        className={s.form}
        onSubmit={(event) => {
          event.preventDefault();
          void onSubmit(new FormData(event.currentTarget));
        }}
      >
        <FieldLabel>
          智能体标识
          <TextField name="id" defaultValue={preferred?.id} required pattern=".*\S.*" />
        </FieldLabel>
        <FieldLabel>
          启动命令
          <TextField name="command" defaultValue={preferred?.command} required pattern=".*\S.*" />
        </FieldLabel>
        <FieldLabel>
          启动参数（每行一个）
          <TextArea name="args" defaultValue={preferred?.args.join('\n')} />
        </FieldLabel>
        <Button type="submit" variant="primary" disabled={saving}>
          保存
        </Button>
      </form>
    </Dialog>
  );
}

/** 外部提供方设置右栏中的自定义启动命令表单。 */
export function CustomCommandDetail({
  isCustom,
  preferred,
  saving,
  onSaveCustom,
  onResetAuto,
}: {
  isCustom: boolean;
  preferred: WorkbenchSnapshot['preferredAgent'];
  saving: boolean;
  onSaveCustom: (data: FormData) => Promise<void>;
  onResetAuto: () => void;
}) {
  return (
    <>
      <div className={d.detailHead}>
        <div className={d.detailTitle}>
          <ProviderGlyph id="custom" size={20} />
          <h3>自定义启动命令</h3>
          {isCustom && <Badge tone="accent">当前默认</Badge>}
        </div>
      </div>
      <form
        className={d.customForm}
        onSubmit={(event) => {
          event.preventDefault();
          void onSaveCustom(new FormData(event.currentTarget));
        }}
      >
        <div className={d.detailRowStacked}>
          <div className={d.rowLabel}>
            <strong>高级选项</strong>
            <small>接入任意兼容 ACP 协议的本地可执行命令，保存后自动设为默认导演。</small>
          </div>
        </div>
        <div className={d.customFieldCol}>
          <label>
            名称标识
            <TextField
              name="id"
              defaultValue={isCustom ? preferred?.id : ''}
              placeholder="例如 my-agent"
              required
              pattern=".*\S.*"
            />
          </label>
        </div>
        <div className={d.customFieldCol}>
          <label>
            启动命令
            <TextField
              name="command"
              defaultValue={isCustom ? preferred?.command : ''}
              placeholder="例如 /usr/local/bin/my-acp-agent"
              required
              pattern=".*\S.*"
            />
          </label>
        </div>
        <div className={d.customFieldCol}>
          <label>
            启动参数（每行一个，可选）
            <TextArea
              name="args"
              defaultValue={isCustom ? preferred?.args.join('\n') : ''}
              placeholder="--acp"
            />
          </label>
        </div>
        <div className={d.actionFooter}>
          <div className={d.actionPrimaryGroup}>
            <Button type="submit" variant="primary" disabled={saving}>
              保存并设为默认
            </Button>
            {isCustom && (
              <Button type="button" variant="subtle" disabled={saving} onClick={onResetAuto}>
                恢复自动选择
              </Button>
            )}
          </div>
        </div>
      </form>
    </>
  );
}

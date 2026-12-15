import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../shared/model';
import { ConversationPanel, type ConversationPanelProps } from './panel/ConversationPanel';
import { AgentSettingsView } from './settings/AgentSettingsView';

/** 设置页展示精简 C 端 AI 导演面板，工作台侧栏展示完整对话流。 */
export function AgentPanel(
  props: ConversationPanelProps | { mode: 'settings'; snapshot: WorkbenchSnapshot; send: Send },
) {
  if (!('mode' in props)) return <ConversationPanel {...props} />;
  return <AgentSettingsView snapshot={props.snapshot} send={props.send} />;
}

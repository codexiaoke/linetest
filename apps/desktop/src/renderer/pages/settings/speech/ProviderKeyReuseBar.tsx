import { useState } from 'react';
import type { LocalModelCapability, WorkbenchSnapshot } from '@linetest/contracts';
import { reusableSpeechKeys, type Send } from '../../../shared/model';
import { Button } from '../../../shared/ui';
import f from '../SettingsForms.module.css';

/** 只提交账号 ID 和目标，成功后由宿主推送新配置，不读取或回填凭据。 */
export function ProviderKeyReuseBar({
  providers,
  target,
  send,
  disabled,
  onReused,
}: {
  providers: WorkbenchSnapshot['builtinProviders'];
  target: LocalModelCapability;
  send: Send;
  disabled: boolean;
  onReused?: () => void;
}) {
  const [pending, setPending] = useState(false);
  const keys = reusableSpeechKeys(providers, target);
  if (!keys.length) return null;
  async function reuse(providerAccountId: string) {
    setPending(true);
    try {
      if (await send({ type: 'reuse_provider_key_for_speech', providerAccountId, target }))
        onReused?.();
    } finally {
      setPending(false);
    }
  }
  return (
    <div className={f.inlineItems} role="group" aria-label="沿用内置导演的密钥">
      <span className={f.sectionMeta}>内置导演已配置</span>
      {keys.map(({ id, label, account }) => (
        <Button
          key={id}
          variant="subtle"
          title={account}
          disabled={pending || disabled}
          onClick={() => reuse(id)}
        >
          一键沿用 {label} Key
          {keys.filter((key) => key.label === label).length > 1 && '（' + account + '）'}
        </Button>
      ))}
    </div>
  );
}

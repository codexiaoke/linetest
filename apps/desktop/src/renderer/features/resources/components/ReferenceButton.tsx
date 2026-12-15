import { useContext } from 'react';
import { promptReferenceLabel, type PromptReference } from '@linetest/contracts';
import { DirectorComposerContext } from '../../../shared/model';
import { Button } from '../../../shared/ui';

/** 资源抽屉各入口只引用原始标识，不提交编辑命令。 */
export function ReferenceButton({
  target,
  text,
  name,
}: {
  target: PromptReference;
  text: string;
  name: string;
}) {
  const composer = useContext(DirectorComposerContext);
  const action = target.kind === 'annotation' ? '交给导演' : '引用';
  return (
    <Button
      size="xs"
      variant="subtle"
      aria-label={action + name}
      disabled={!composer}
      onClick={() =>
        composer?.addReference({ ...target, label: promptReferenceLabel(target, text) })
      }
    >
      {action}
    </Button>
  );
}

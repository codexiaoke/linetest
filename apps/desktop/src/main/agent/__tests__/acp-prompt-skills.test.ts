import { describe, expect, it } from 'vitest';
import { buildTurnPrompt, type BuildTurnPromptInput } from '../acp/acp-prompt-builder.js';

function createHost(): BuildTurnPromptInput['host'] {
  return {
    permissionMode: () => 'auto',
    referenceSource: () => {
      throw new Error('不应在无引用场景下调用 referenceSource');
    },
  };
}

describe('buildTurnPrompt ACP 技能调用去重', () => {
  it('正文已含句中 $ego-browser 时不再重复前置同名令牌，未含时正常前置', () => {
    const inline = buildTurnPrompt({
      host: createHost(),
      text: '先用 $ego-browser 去看一下风格',
      options: { skills: ['acp:$ego-browser'] },
      canReceiveImages: false,
      redact: undefined,
      primedGuide: true,
      lastInformedPermissionMode: 'auto',
    });
    expect(inline.prompt[0]).toEqual({ type: 'text', text: '先用 $ego-browser 去看一下风格' });
    expect(inline.skillTags).toEqual([{ id: 'acp:$ego-browser', label: 'ego-browser' }]);

    const leading = buildTurnPrompt({
      host: createHost(),
      text: '去看一下风格',
      options: { skills: ['acp:$ego-browser'] },
      canReceiveImages: false,
      redact: undefined,
      primedGuide: true,
      lastInformedPermissionMode: 'auto',
    });
    expect(leading.prompt[0]).toEqual({ type: 'text', text: '$ego-browser 去看一下风格' });

    const prefixCollision = buildTurnPrompt({
      host: createHost(),
      text: '先用 $ego-browser-pro 去看一下',
      options: { skills: ['acp:$ego-browser'] },
      canReceiveImages: false,
      redact: undefined,
      primedGuide: true,
      lastInformedPermissionMode: 'auto',
    });
    expect(prefixCollision.prompt[0]).toEqual({
      type: 'text',
      text: '$ego-browser 先用 $ego-browser-pro 去看一下',
    });
  });
});

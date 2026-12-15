import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ClarificationCardView } from '../cards/ClarificationCardView';
import { clarificationResponse, type Question } from '../review/card-responses';

it('只替换固定提示，保留真实问题与原始提交值，历史显示所选项', () => {
  const item: Question = {
    kind: 'clarification',
    requestId: 'ask',
    status: 'pending',
    prompt:
      '怎么剪？\nCODEX keeps working while you answer. Your answer continues the conversation！',
    fields: [
      {
        id: 'style',
        kind: 'multiple_choice',
        required: true,
        label: '节奏',
        options: [
          { id: 'other', label: 'None of the above' },
          { id: 'slow', label: 'Slow motion' },
        ],
      },
      { id: 'note', kind: 'text', label: 'Additional answer or note', required: false },
    ],
  };
  const render = (question: Question) =>
    renderToStaticMarkup(<ClarificationCardView item={question} send={vi.fn()} />);
  const html = render(item);
  expect(html).toMatch(
    /导演想问你.*怎么剪？.*回答后导演会接着做.*节奏.*都不是.*Slow motion.*补充说明（可选）/s,
  );
  expect(html).not.toMatch(/codex|additional answer|none of the above/i);
  const form = new FormData();
  form.set('style', 'other');
  expect(clarificationResponse(item, form)).toMatchObject({ answers: { style: ['other'] } });
  expect(
    render({ ...item, status: 'answered', selectedLabels: ['None of the above', 'Slow motion'] }),
  ).toContain('已回答：都不是、Slow motion');
});

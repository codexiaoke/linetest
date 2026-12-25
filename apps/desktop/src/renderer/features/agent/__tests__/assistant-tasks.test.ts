import { emptyDirector, renderDirector } from './agent-panel-harness';
import { expect, it } from 'vitest';
import { namedTask, resolveTask } from '../collaboration/names';

const deepseek = {
  id: 'builtin:ds/chat',
  label: '我的账号 / DeepSeek Chat',
  names: ['DeepSeek', 'DeepSeek Chat'],
};
const codex = { id: 'codex', label: 'Codex', names: ['Codex'] };
it('点名只认直接分派或开头的 @，讨论、否定、引用、建议和普通发送都不委派', () => {
  for (const text of [
    '写剧本',
    '我想让 DeepSeek 写剧本',
    'DeepSeek 和 Codex 哪个适合写剧本？',
    '别让 DeepSeek 写剧本',
    '> 让 DeepSeek 写剧本',
    '让 DeepSeek 写剧本合适吗？',
    '让 DeepSeek 写剧本这句话是什么意思',
    '让 DeepSeek 写剧本，我打个比方',
    '让 DeepSeek 写剧本只是举例',
    '让 DeepSeek 写剧本的时候你在做什么呢',
    '让 DeepSeek 写剧本还是让 Codex 写代码',
    '让 DeepSeek 和 Codex 比一比',
    '让 DeepSeek 不要写剧本',
    '让角色说再见',
    '让 Codex 写代码还是让 DeepSeek 写？',
  ]) {
    expect(namedTask(text, [deepseek, codex]), text).toBeUndefined();
  }
  expect(namedTask('让 DeepSeek 写剧本', [deepseek, codex])).toMatchObject({
    task: '写剧本',
    target: deepseek,
  });
  expect(namedTask('让 DeepSeek 把这段改成旁白', [deepseek, codex])?.target).toBe(deepseek);
  expect(namedTask('请让codex写动画代码', [deepseek, codex])).toMatchObject({
    task: '写动画代码',
    target: codex,
  });
  expect(namedTask('@DeepSeek Chat 帮我整理第一幕', [deepseek, codex])).toMatchObject({
    task: '帮我整理第一幕',
    target: deepseek,
  });
});
it('同名或未配置的目标不给别的模型，已指定的精确型号优先', () => {
  const other = {
    id: 'builtin:other/model',
    label: '第二账号 / DeepSeek R1',
    names: ['DeepSeek', 'DeepSeek R1'],
  };
  expect(namedTask('让 DeepSeek 写剧本', [deepseek, other])?.target).toBeUndefined();
  expect(namedTask('让 DeepSeek R1 写剧本', [deepseek, other])?.target).toBe(other);
  expect(namedTask('让 DeepSeek 写剧本', [codex])).toMatchObject({
    task: '写剧本',
    name: 'DeepSeek',
  });
  expect(resolveTask('DeepSeek', [codex])).toEqual([]);
});

it('空作品的协作卡展示任务、正文和独立操作，不抢占导演输入', () => {
  const snapshot = emptyDirector();
  const task = {
    id: 'child',
    label: '编剧',
    task: '写一段开场',
    anchor: null,
    result: '',
  };
  const render = (status: 'running' | 'completed') =>
    renderDirector({
      ...snapshot,
      session: {
        ...snapshot.session,
        assistantTasks: [{ ...task, status, result: status === 'completed' ? '**火车进站**' : '' }],
      },
    });
  expect(render('running')).toContain('停止协作');
  expect(render('running')).not.toContain('停止生成');
  expect(render('completed')).toContain('引用给导演');
  expect(render('completed')).toContain('<strong>火车进站</strong>');
  expect(render('completed')).not.toContain('停止协作');
});

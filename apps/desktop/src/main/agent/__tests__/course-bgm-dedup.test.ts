import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { removeProcessFixture } from '../../__tests__/fixtures/process-directory.js';
import { CourseService } from '../../domains/work/index.js';
import { collectCourseUsedBgm } from '../video-tools/read/course-bgm.js';
import { openWork } from './director-tools-harness.js';

it('set_audio.sfx[].pan 通过修改卡持久化到音效片段 gain 效果中', async () => {
  const f = await openWork();
  const { card } = await f.edit({
    ops: [
      {
        op: 'set_audio',
        sfx: [{ presetId: 'whoosh', atSec: 2, pan: [-0.85, 0.85] }],
      },
    ],
  });
  await f.review(card.cardId, 'accept');
  const sfxClip = f
    .work()
    .tracks.filter((track) => track.kind === 'audio')
    .flatMap((track) => track.clips)
    .find((clip) =>
      clip.effects.some((effect) => effect.kind === 'gain' && effect.pan !== undefined),
    );
  expect(sfxClip?.effects.find((effect) => effect.kind === 'gain')?.pan).toEqual([-0.85, 0.85]);
  // 独立作品（非课程目录）不返回 courseUsedBgm。
  expect((await f.outline()).courseUsedBgm).toBeUndefined();
});

it('同课程跨集 inspect_work 返回相邻课节已用底乐以主动避重，且不重复列出本集', async () => {
  const courseDir = mkdtempSync(join(tmpdir(), 'lt-course-bgm-'));
  onTestFinished(() => removeProcessFixture(courseDir));
  const course = new CourseService();
  course.createCourse(courseDir, { title: '动效体系课' });
  const ep1 = course.createEpisode({ title: '第一课：开场节奏', relativeDir: '01-opening' });
  const ep2 = course.createEpisode({ title: '第二课：转场语法', relativeDir: '02-transitions' });
  const ep1Dir = course.resolveEpisodeDirectory(ep1.id);
  const ep2Dir = course.resolveEpisodeDirectory(ep2.id);
  course.closeCourse();

  const f = await openWork();
  await f.host.dispatch({ type: 'open_work', directory: ep1Dir });
  await f.host.dispatch({ type: 'insert_bgm_preset', presetId: 'pulse_investigation' });
  expect(collectCourseUsedBgm(ep1Dir)).toEqual([]);
  expect(collectCourseUsedBgm(ep2Dir)).toEqual([
    {
      episodeTitle: '第一课：开场节奏',
      presetId: 'pulse_investigation',
      title: '悬疑推理脉冲',
    },
  ]);

  await f.host.dispatch({ type: 'open_work', directory: ep2Dir });
  await f.newConversation();
  const ep2Outline = await f.outline();
  expect(ep2Outline.courseUsedBgm).toEqual([
    {
      episodeTitle: '第一课：开场节奏',
      presetId: 'pulse_investigation',
      title: '悬疑推理脉冲',
    },
  ]);
});

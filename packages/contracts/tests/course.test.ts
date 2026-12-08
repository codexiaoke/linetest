import { expect, expectTypeOf, it } from 'vitest';
import {
  CourseDocumentSchema,
  CourseSnapshotSchema,
  DEFAULT_WORK_VISUAL_THEME,
  WorkbenchSnapshotSchema,
  type CourseEpisodeStatus,
} from '../src/index.js';
import { emptySnapshot } from './fixtures.js';

const timestamp = '2026-12-08T06:00:00.000Z';
const episode = { id: 'intro', title: '缓存入门', relativeDir: '01-缓存入门', order: 0 };
const course = {
  schemaVersion: 1,
  metadata: { id: 'cache', title: '缓存原理', createdAt: timestamp, updatedAt: timestamp },
  styleTemplate: {
    visualTheme: DEFAULT_WORK_VISUAL_THEME,
    aspectRatio: '16:9',
    fps: { numerator: 24000, denominator: 1001 },
    voicePluginId: 'speech',
    voiceId: 'zh-CN',
    speakingRate: 1.1,
    bgmAssetRelativePath: 'shared/音乐.wav',
    introTemplatePath: 'shared/片头.tsx',
    outroTemplatePath: 'shared/片尾.tsx',
  },
  episodes: [episode],
};
const hit = {
  episodeId: episode.id,
  episodeTitle: episode.title,
  relativeDir: episode.relativeDir,
  clipId: 'cache-diagram',
  clipTitle: '缓存图解',
  startTick: 720_000,
  endTick: 900_000,
  provenanceId: 'code',
  source: { kind: 'code', file: 'cache.ts', startLine: 1, endLine: 5 },
  stale: true,
  reason: '绑定的源码已有变更',
};
const snapshotInput = {
  courseDirectory: '/tmp/synthetic-course',
  course,
  activeEpisodeId: episode.id,
  episodes: [
    {
      episodeId: episode.id,
      title: episode.title,
      relativeDir: episode.relativeDir,
      order: episode.order,
      durationTicks: 1_200_000,
      clipCount: 3,
      needsReviewCount: 1,
      unconfirmedLicenseCount: 0,
      exists: true,
      updatedAt: timestamp,
    },
  ],
};

it('课程清单保留课节顺序与共享风格，未登记共享来源时默认空数组', () => {
  expect(CourseDocumentSchema.parse(course)).toEqual({ ...course, sharedSources: [] });
  const sharedSource = {
    id: 'repo',
    kind: 'code_repo',
    path: '/tmp/synthetic-repo',
    label: '课程示例仓库',
    sha256: 'a'.repeat(64),
    updatedAt: timestamp,
  };
  const input = { ...course, sharedSources: [sharedSource] };
  expect(CourseDocumentSchema.parse(JSON.parse(JSON.stringify(input)))).toEqual(input);
  expect(
    CourseDocumentSchema.safeParse({ ...input, sharedSources: [{ ...sharedSource, sha256: 'a' }] })
      .success,
  ).toBe(false);
});

it.each(['../escape', '/abs', 'C:\\abs', '..', 'nested/episode', '%2e%2e'])(
  '拒绝课节目录 %s',
  (relativeDir) => {
    expect(
      CourseDocumentSchema.safeParse({ ...course, episodes: [{ ...episode, relativeDir }] })
        .success,
    ).toBe(false);
  },
);

it.each([
  { ...episode, relativeDir: '02-缓存更新', order: 1 },
  { ...episode, id: 'next', order: 1 },
])('拒绝课节 ID 或目录名重复 %o', (duplicate) => {
  expect(
    CourseDocumentSchema.safeParse({ ...course, episodes: [episode, duplicate] }).success,
  ).toBe(false);
});

it('课程快照冻结所有嵌套数据并保留可跳转的出处刻度', () => {
  expect(CourseSnapshotSchema.parse({ ...snapshotInput, activeEpisodeId: null }).staleHits).toEqual(
    [],
  );
  const snapshot = CourseSnapshotSchema.parse({ ...snapshotInput, staleHits: [hit] });
  expectTypeOf(snapshot.episodes).toEqualTypeOf<readonly Readonly<CourseEpisodeStatus>[]>();
  expect(snapshot.staleHits).toEqual([hit]);
  for (const object of [
    snapshot,
    snapshot.course.episodes,
    snapshot.course.episodes[0],
    snapshot.course.styleTemplate.fps,
    snapshot.episodes[0],
    snapshot.staleHits[0]?.source,
  ]) {
    expect(object).toBeDefined();
    expect(Object.isFrozen(object)).toBe(true);
  }
  expect(Object.isFrozen(course.episodes)).toBe(false);
  expect(Object.isFrozen(hit.source)).toBe(false);
  expect(WorkbenchSnapshotSchema.parse({ ...emptySnapshot, course: snapshot }).course).toEqual(
    snapshot,
  );
  expect(
    CourseSnapshotSchema.safeParse({
      ...snapshotInput,
      staleHits: [{ ...hit, endTick: hit.startTick }],
    }).success,
  ).toBe(false);
});

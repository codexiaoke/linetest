import { expect, it } from 'vitest';
import {
  DesktopRequestSchema,
  VideoToolSchemas,
  WorkCommandSchema,
  WorkDocumentSchema,
  deriveWorkTitle,
  isUntitledWorkDirName,
} from '../src/index.js';
import { work } from './fixtures.js';

const create = { type: 'create_work', title: '视频' };
const rename = { type: 'set_work_title', titleSource: 'director', title: '晨雾' };
const edit = VideoToolSchemas.edit_timeline.input;

it('旧作品和未传来源的新建请求不补写字段，新建和改名各自限制可写来源', () => {
  expect(WorkDocumentSchema.parse(work).metadata).not.toHaveProperty('titleSource');
  expect(DesktopRequestSchema.parse(create)).toStrictEqual(create);
  for (const titleSource of ['user', 'prompt']) {
    const request = { ...create, titleSource };
    expect(DesktopRequestSchema.parse(request)).toStrictEqual(request);
  }
  expect(DesktopRequestSchema.safeParse({ ...create, titleSource: 'director' }).success).toBe(
    false,
  );
  expect(WorkCommandSchema.safeParse({ ...rename, titleSource: 'prompt' }).success).toBe(false);
});

it.each(['', '  ', '晨\n雾', '晨\r雾', '晨雾\n', '片'.repeat(61)])(
  '改名命令与导演工具都拒绝 %j',
  (title) => {
    expect(WorkCommandSchema.safeParse({ ...rename, title }).success).toBe(false);
    expect(edit.safeParse({ ops: [{ op: 'set_style', title }] }).success).toBe(false);
  },
);

it('改名先去除两端空格，允许恰好 60 个字符', () => {
  const title = '🌊'.repeat(60);
  const padded = ' ' + title + ' ';
  expect(WorkCommandSchema.parse({ ...rename, title: padded })).toEqual({ ...rename, title });
  expect(edit.parse({ ops: [{ op: 'set_style', title: padded }] }).ops).toEqual([
    { op: 'set_style', title },
  ]);
});

it('导演不能单传 titleByUser，或通过底层命令自行指定标题来源', () => {
  for (const titleByUser of [true, false])
    expect(() => edit.parse({ ops: [{ op: 'set_style', titleByUser }] })).toThrow(
      'titleByUser 要和 title 一起传。',
    );
  expect(edit.safeParse({ commands: [rename] }).success).toBe(false);
});

it('deriveWorkTitle 去除成片风格与插话前缀，并准确识别占位目录名', () => {
  expect(
    deriveWorkTitle('', '[成片风格] {"label":"口播干货"}\n\n帮我做一条介绍 Linetest 架构的视频'),
  ).toEqual({
    title: '介绍 Linetest 架构的视频',
    titleSource: 'prompt',
  });
  expect(deriveWorkTitle('', '[插话] 做一条《山海经》科普')).toEqual({
    title: '山海经',
    titleSource: 'user',
  });
  expect(isUntitledWorkDirName('未命名作品')).toBe(true);
  expect(isUntitledWorkDirName('未命名作品-2')).toBe(true);
  expect(isUntitledWorkDirName('未命名作品-12')).toBe(true);
  expect(isUntitledWorkDirName('我的作品')).toBe(false);
  expect(isUntitledWorkDirName('未命名作品-副本')).toBe(false);
});

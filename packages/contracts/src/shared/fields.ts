import { z } from 'zod';

/** 空白标识不可用于跨轨道、命令或元素寻址。 */
export const IdSchema = z.string().min(1).regex(/\S/);

/** 新建时只能标明首句推导或用户命名，导演命名必须经过修改卡。 */
export const WorkTitleSourceSchema = z.enum(['prompt', 'director', 'user']);

/** 改名与首句取名一样按 Unicode 码点计数。先拒绝换行，再去除两端空白。 */
export const WorkTitleEditSchema = z
  .string()
  .regex(/^[^\r\n\u2028\u2029]*$/u)
  .trim()
  .min(1)
  .refine((title) => Array.from(title).length <= 60)
  .meta({ maxLength: 60 });

/** 所有边均采用相对画面宽高的比例，选区和裁切框不得超出画面。 */
export const NormalizedRectSchema = z
  .strictObject({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().positive().max(1),
    height: z.number().positive().max(1),
  })
  .refine((r) => r.x + r.width <= 1 && r.y + r.height <= 1, '矩形超出画幅');

/** 按作用域检查语义 ID，避免编辑命令同时命中多个对象。 */
export function haveUniqueIds(items: readonly { id: string }[]): boolean {
  return new Set(items.map((item) => item.id)).size === items.length;
}

/** 内容指纹采用小写十六进制，便于素材去重与跨作品比较。 */
export const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

// 作品内使用可移植的规范相对路径；宿主读取或移动文件前还须解析真实路径。
function isPortableSegment(value: string): boolean {
  return (
    value.length > 0 &&
    !value.startsWith('.') &&
    !/[<>:"|?*\\/]|%[a-f\d]{2}/i.test(value) &&
    Array.from(value).every((ch) => ch.charCodeAt(0) >= 32) &&
    !/[. ]$/.test(value) &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)
  );
}
/** 课节直接位于课程目录下，只接受单个可移植目录名。 */
export const SafeRelativeDirSchema = z.string().refine(isPortableSegment, '课节目录名不合法');
/** 课程内的模板和共享素材路径允许子目录，每段都须通过可移植路径校验。 */
export const CourseRelativePathSchema = z
  .string()
  .refine((path) => path.split('/').every(isPortableSegment), '课程内相对路径不合法');

/** 正式与暂存目录分开解析，禁止绝对路径、隐藏跳转、反斜杠与空路径段。 */
function scenePath(prefix: string) {
  return z
    .string()
    .refine(
      (path) =>
        path.startsWith(prefix) &&
        /\.tsx?$/.test(path) &&
        path.slice(prefix.length).split('/').every(isPortableSegment),
      '自定义画面路径不合法',
    );
}
/** 已采用的纯帧画面组件，仅可从作品 scenes/ 下加载。 */
export const PublishedScenePathSchema = scenePath('scenes/');
/** 未接受的画面文件只能保存在专用暂存目录。 */
export const StagingScenePathSchema = scenePath('scenes/.staging/');
/** 随作品归档的原始素材路径，允许自定义子目录与中文文件名。 */
export const WorkAssetPathSchema = z
  .string()
  .refine(
    (path) =>
      path.startsWith('assets/') &&
      path.slice('assets/'.length).split('/').every(isPortableSegment),
    '归档素材路径不合法',
  );
/** 画面内的归一化比例矩形。 */
export type NormalizedRect = z.infer<typeof NormalizedRectSchema>;

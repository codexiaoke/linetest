import { z } from 'zod';

/** 字体 ID 同时是成片专用的 CSS 族名，不占用工作台使用的系统字体名。 */
export const FilmFontSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  usage: z.string(),
  weight: z.string(),
  fallback: z.array(z.string()).readonly(),
});

const sans = ['sans-serif'] as const;
const chinese = ['noto-sans-sc', ...sans] as const;

/** 目录也是随包文件名、导演大纲、CSS 与画布字重范围的唯一来源。 */
export const FILM_FONTS = [
  {
    id: 'noto-sans-sc',
    name: 'Noto Sans SC',
    usage: '通用正文',
    weight: '400 700',
    fallback: sans,
  },
  {
    id: 'noto-serif-sc',
    name: 'Noto Serif SC',
    usage: '编辑、人文、历史',
    weight: '400 700',
    fallback: chinese,
  },
  {
    id: 'lxgw-wenkai',
    name: '霞鹜文楷',
    usage: '手写、温和、教育',
    weight: '400',
    fallback: chinese,
  },
  { id: 'smiley-sans', name: '得意黑', usage: '潮流标题', weight: '400', fallback: chinese },
  { id: 'zcool-kuaile', name: '站酷快乐体', usage: '童趣、轻松', weight: '400', fallback: chinese },
  { id: 'inter', name: 'Inter', usage: '拉丁正文、数字读数', weight: '400 700', fallback: chinese },
  {
    id: 'jetbrains-mono',
    name: 'JetBrains Mono',
    usage: '代码、等宽数字',
    weight: '400 700',
    fallback: chinese,
  },
] as const satisfies readonly z.infer<typeof FilmFontSchema>[];

/** 旧工程可保留自定义名称，新增值由目录提供补全。 */
export const FilmFontIdSchema = z.enum(FILM_FONTS.map(({ id }) => id));

/** 脚本只能读出字符串，不能改写后续帧的字体选择。 */
export const FILM_FONT_STACKS = Object.freeze(
  Object.fromEntries(FILM_FONTS.map(({ id, fallback }) => [id, [id, ...fallback].join(', ')])),
);

/** 只展开内置 ID，用户传入的旧名称仍交由原渲染器转义。 */
export function filmTheme<T extends { fontFamily: string }>(theme: T) {
  const id = theme.fontFamily;
  return Object.freeze({
    ...theme,
    fontFamily: Object.hasOwn(FILM_FONT_STACKS, id) ? FILM_FONT_STACKS[id] : id,
  });
}

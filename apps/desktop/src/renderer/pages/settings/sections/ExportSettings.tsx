import s from '../SettingsPage.module.css';
import e from './ExportSettings.module.css';

const SHORTCUT_GROUPS: readonly {
  title: string;
  items: readonly [string, string][];
}[] = [
  {
    title: '播放与预览',
    items: [
      ['Space', '播放 / 暂停'],
      ['← / →', '上一帧 / 下一帧'],
    ],
  },
  {
    title: '时间轴剪辑',
    items: [
      ['⌘/Ctrl+Z', '撤销'],
      ['⌘/Ctrl+Shift+Z', '重做'],
      ['⌘/Ctrl+B', '在播放头处切分'],
      ['⌘/Ctrl+C / V', '复制 / 粘贴'],
      ['⌘/Ctrl+D', '复制副本'],
      ['⌘/Ctrl+A', '全选片段'],
      ['Delete / ⌫', '删除选中片段'],
    ],
  },
  {
    title: '视图与作品',
    items: [
      ['⌘/Option + 滚轮', '缩放时间轴'],
      ['⌘/Ctrl + = / - / 0', '放大 / 缩小 / 重置视图'],
      ['⌘/Ctrl+N', '新建作品'],
      ['⌘/Ctrl+O', '打开已有作品'],
    ],
  },
];

/** 工作台常用快捷键速查列表。 */
export function ExportSettings() {
  return (
    <div className={s.stack}>
      {SHORTCUT_GROUPS.map((group) => (
        <div key={group.title} className={s.card}>
          <strong className={s.cardHead}>{group.title}</strong>
          <dl className={e.shortcutList}>
            {group.items.map(([key, action]) => (
              <div key={key}>
                <dt>{action}</dt>
                <dd>
                  <kbd>{key}</kbd>
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  );
}

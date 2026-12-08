import { Badge, Button, TextField } from '../../shared/ui';
import type { Send } from '../../shared/model';
import s from './SettingsPage.module.css';
import e from './ExportSettings.module.css';

const EXPORT_SPECS = [
  { label: '视频封装', value: 'H.264 MP4' },
  { label: '支持画幅', value: '16:9 / 9:16' },
  { label: '字幕文件', value: '.srt / .vtt' },
  { label: '旁白闪避', value: '−10 dB', detail: '默认值，可自定义' },
] as const;

const SHORTCUT_GROUPS: readonly {
  title: string;
  items: readonly [string, string][];
}[] = [
  {
    title: '播放与走带',
    items: [
      ['Space', '播放或暂停'],
      ['← / →', '上一帧或下一帧'],
    ],
  },
  {
    title: '时间轴剪辑',
    items: [
      ['⌘/Ctrl+Z', '撤销'],
      ['⌘/Ctrl+Shift+Z', '重做'],
      ['⌘/Ctrl+B', '在播放头处切分片段'],
      ['⌘/Ctrl+C / V', '复制 / 粘贴至播放头'],
      ['⌘/Ctrl+D', '创建已选片段副本'],
      ['⌘/Ctrl+A', '全选时间轴片段'],
      ['Delete / ⌫', '删除已选未锁定片段'],
    ],
  },
  {
    title: '视图与工程',
    items: [
      ['⌘/Option + 滚轮', '围绕指针缩放时间轴'],
      ['⌘/Ctrl + = / - / 0', '放大 / 缩小 / 重置时间轴缩放'],
      ['⌘/Ctrl+N', '新建作品（首页）'],
      ['⌘/Ctrl+O', '打开已有作品目录（首页）'],
    ],
  },
];

/** 展示本地导出规格、全局 FFmpeg 配置和工作台快捷键。 */
export function ExportSettings({ ffmpegPath, send }: { ffmpegPath: string | null; send: Send }) {
  return (
    <div className={s.stack}>
      <div className={s.card}>
        <div className={s.cardHead}>
          <strong>本地导出规格</strong>
        </div>
        <p className={s.cardDesc}>在工作台选择「导出 MP4」，按选定的画幅、分辨率和帧率逐帧渲染。</p>
        <div className={e.specGrid}>
          {EXPORT_SPECS.map((spec) => (
            <div key={spec.label} className={e.specItem}>
              <span>{spec.label}</span>
              <strong>{spec.value}</strong>
              {'detail' in spec && <small>{spec.detail}</small>}
            </div>
          ))}
        </div>
      </div>

      <form
        key={ffmpegPath}
        className={s.card}
        onSubmit={async (event) => {
          event.preventDefault();
          const value = new FormData(event.currentTarget).get('path');
          if (typeof value === 'string' && value.trim())
            await send({ type: 'set_ffmpeg_path', path: value.trim() });
        }}
      >
        <div className={s.cardHead}>
          <strong>纯 LGPL FFmpeg 路径（可选）</strong>
          <Badge tone={ffmpegPath ? 'accent' : 'default'}>
            {ffmpegPath ? '已自定义' : '自动探测'}
          </Badge>
        </div>
        <p className={s.cardDesc} id="ffmpeg-path-help">
          填写纯 LGPL 构建的可执行文件绝对路径。清空后恢复自动探测。
        </p>
        <div className={e.pathRow}>
          <TextField
            name="path"
            aria-label="纯 LGPL FFmpeg 路径"
            aria-describedby="ffmpeg-path-help"
            defaultValue={ffmpegPath ?? ''}
            placeholder="/path/to/ffmpeg"
          />
          <div className={e.pathActions}>
            <Button type="submit" size="md" variant="primary">
              保存路径
            </Button>
            <Button
              size="md"
              variant="subtle"
              onClick={(event) => {
                event.currentTarget.form?.reset();
                void send({ type: 'set_ffmpeg_path', path: null });
              }}
            >
              清空路径
            </Button>
          </div>
        </div>
      </form>

      <div className={s.stack}>
        <h3 className={s.groupHeading}>工作台快捷键</h3>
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
    </div>
  );
}

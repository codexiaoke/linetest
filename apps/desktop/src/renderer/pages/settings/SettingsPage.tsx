import { useState } from 'react';
import { Badge, Button, FieldLabel, Icon, Switch, TextField, ThemeSwitcher } from '../../shared/ui';
import { Navigate, useParams, useNavigate } from 'react-router';
import type { UiTheme, WorkbenchSnapshot } from '@linetest/contracts';
import {
  AiChat02Icon,
  ArrowLeft01Icon,
  CheckmarkCircle02Icon,
  ComputerIcon,
  Film01Icon,
  Image02Icon,
  KeyboardIcon,
  Layers01Icon,
  Mic01Icon,
  Moon02Icon,
  PaintBoardIcon,
  PuzzleIcon,
  SparklesIcon,
  Sun03Icon,
} from '@hugeicons/core-free-icons';
import type { Send } from '../../shared/model';

import { AgentPanel } from '../../features/agent';
import s from './SettingsPage.module.css';

const SECTIONS = [
  {
    id: 'appearance',
    label: '外观主题',
    subtitle: '调整工作台明暗风格，与成片画面配色严格隔离。',
    icon: PaintBoardIcon,
  },
  {
    id: 'agent',
    label: '智能体通道',
    subtitle: '配置本机 ACP 智能体适配器并查看当前会话状态。',
    icon: AiChat02Icon,
  },
  {
    id: 'export',
    label: '导出与快捷键',
    subtitle: '查看本地逐帧导出规格与工作台常用键盘快捷键。',
    icon: KeyboardIcon,
  },
  {
    id: 'plugins',
    label: '扩展插件',
    subtitle: '启用并配置本机语音、素材库等插件（配置保存在本地 config.json，不进入作品目录）。',
    icon: PuzzleIcon,
  },
] as const;

const THEME_CARDS: readonly {
  value: UiTheme;
  label: string;
  desc: string;
  icon: typeof Moon02Icon;
}[] = [
  { value: 'dark', label: '暗黑科技', desc: '深色剪辑台，长时间监看更聚焦', icon: Moon02Icon },
  { value: 'light', label: '白天明亮', desc: '清爽高对比，明亮办公环境更清晰', icon: Sun03Icon },
  { value: 'system', label: '跟随系统', desc: '随 macOS 外观自动切换明暗主题', icon: ComputerIcon },
];

const EXPORT_SPECS = [
  { label: '视频封装', value: 'H.264 MP4' },
  { label: '支持画幅', value: '16:9 / 9:16' },
  { label: '字幕文件', value: '.srt / .vtt' },
  { label: '自动闪避', value: '旁白出现 −10 dB' },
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

const FUTURE_PLUGIN_SLOTS = [
  {
    name: '生成模型',
    desc: '接入第三方文生图、文生视频与背景音乐生成能力（尚未开放安装）。',
    icon: SparklesIcon,
  },
  {
    name: '视觉原语包',
    desc: '扩展可逐帧确定性渲染的图表、动画与交互组件（尚未开放安装）。',
    icon: Layers01Icon,
  },
] as const;

function PluginConfigCard({
  plugin,
  send,
}: {
  plugin: WorkbenchSnapshot['plugins'][number];
  send: Send;
}) {
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const icon = plugin.kind === 'speech' ? Mic01Icon : Image02Icon;
  const slotLabel = plugin.kind === 'speech' ? '语音对齐' : '素材源';

  async function submitSettings(form: HTMLFormElement, enabled: boolean) {
    if (saving) return;
    const data = new FormData(form);
    const settings: Record<string, string> = {};
    for (const [k, v] of data.entries()) {
      if (typeof v === 'string') settings[k] = v;
    }
    setSaving(true);
    setSavedNotice(false);
    try {
      if (
        await send({
          type: 'configure_plugin',
          pluginId: plugin.id,
          enabled,
          settings,
        })
      ) {
        setSavedNotice(true);
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={s.card}>
      <div className={s.pluginHead}>
        <span className={s.pluginIcon}>
          <Icon icon={icon} size={16} />
        </span>
        <div className={s.pluginTitleCol}>
          <strong>{plugin.name}</strong>
          <small>{slotLabel}</small>
        </div>
        <Badge tone={plugin.enabled && plugin.configured ? 'accent' : 'default'}>
          {plugin.enabled ? (plugin.configured ? '已启用' : '待填参数') : '未启用'}
        </Badge>
        <Switch
          aria-label={'启用 ' + plugin.name}
          checked={plugin.enabled}
          disabled={saving}
          onChange={(checked) => {
            void send({
              type: 'configure_plugin',
              pluginId: plugin.id,
              enabled: checked,
              settings: {},
            });
          }}
        />
      </div>
      <p className={s.cardDesc}>{plugin.description}</p>
      {plugin.tools.length > 0 && (
        <div className={s.toolTags}>
          <span>已挂载 ACP 工具：</span>
          {plugin.tools.map((tool) => (
            <code key={tool}>{tool}</code>
          ))}
        </div>
      )}
      <form
        className={s.pluginForm}
        onSubmit={(e) => {
          e.preventDefault();
          void submitSettings(e.currentTarget, plugin.enabled);
        }}
      >
        {plugin.id === 'mcp_speech' ? (
          <div className={s.pluginFields}>
            <FieldLabel>
              可执行命令（绝对路径或命令名）
              <TextField
                name="command"
                defaultValue={plugin.publicSettings.command ?? ''}
                placeholder="/path/to/venv/bin/python"
              />
            </FieldLabel>
            <FieldLabel>
              脚本与参数（空格分隔，含空格请加引号）
              <TextField
                name="args"
                defaultValue={plugin.publicSettings.args ?? ''}
                placeholder="/path/to/tts_mcp_server.py"
              />
            </FieldLabel>
            <FieldLabel>
              MCP 工具名
              <TextField
                name="toolName"
                defaultValue={plugin.publicSettings.toolName ?? ''}
                placeholder="generate_voiceover"
              />
            </FieldLabel>
            <FieldLabel>
              音频处理（clarity / off）
              <TextField
                name="processing"
                defaultValue={plugin.publicSettings.processing ?? ''}
                placeholder="clarity"
              />
            </FieldLabel>
            <FieldLabel>
              朗读语言
              <TextField
                name="language"
                defaultValue={plugin.publicSettings.language ?? ''}
                placeholder="Chinese"
              />
            </FieldLabel>
            <FieldLabel>
              随机种子（可选整数，留空随机）
              <TextField
                name="seed"
                defaultValue={plugin.publicSettings.seed ?? ''}
                placeholder="例如 20261114"
              />
            </FieldLabel>
          </div>
        ) : plugin.id === 'openai_speech' ? (
          <div className={s.pluginFields}>
            <FieldLabel>
              Base URL
              <TextField
                name="baseUrl"
                defaultValue={plugin.publicSettings.baseUrl ?? ''}
                placeholder="https://api.openai.com/v1"
              />
            </FieldLabel>
            <FieldLabel>
              API Key（仅存本机 0600 配置）
              <TextField
                name="apiKey"
                type="password"
                defaultValue=""
                placeholder={plugin.hasSecret ? '已保存（留空保持不变）' : 'sk-...'}
              />
            </FieldLabel>
            <FieldLabel>
              TTS 模型
              <TextField
                name="ttsModel"
                defaultValue={plugin.publicSettings.ttsModel ?? ''}
                placeholder="gpt-4o-mini-tts"
              />
            </FieldLabel>
            <FieldLabel>
              默认音色
              <TextField
                name="voice"
                defaultValue={plugin.publicSettings.voice ?? ''}
                placeholder="alloy"
              />
            </FieldLabel>
          </div>
        ) : (
          <FieldLabel>
            本地素材库目录（绝对路径）
            <TextField
              name="libraryDir"
              defaultValue={plugin.publicSettings.libraryDir ?? ''}
              placeholder="/Users/name/Videos/assets"
            />
          </FieldLabel>
        )}
        <div className={s.pluginFormFoot}>
          {savedNotice && <span className={s.savedHint}>已保存至本地 config.json</span>}
          <Button type="submit" size="sm" variant="primary" disabled={saving}>
            保存配置
          </Button>
        </div>
      </form>
    </div>
  );
}

function ThemeMiniPreview({ mode }: { mode: 'dark' | 'light' }) {
  return (
    <div className={s.miniApp} data-theme={mode} aria-hidden="true">
      <div className={s.miniTop}>
        <i />
        <i />
        <i />
      </div>
      <div className={s.miniBody}>
        <div className={s.miniRail} />
        <div className={s.miniMain}>
          <div className={s.miniCanvas} />
          <div className={s.miniTimeline}>
            <span />
            <span />
          </div>
        </div>
        <div className={s.miniSide} />
      </div>
    </div>
  );
}

/** 分区直接映射内存路径，偏好写入均经固定宿主命令。 */
export function SettingsPage({
  snapshot,
  send,
  onBack,
}: {
  snapshot: WorkbenchSnapshot;
  send: Send;
  onBack: () => void;
}) {
  const { tab } = useParams();
  const navigate = useNavigate();
  const current = SECTIONS.find((item) => item.id === tab);
  if (!current) return <Navigate to="../appearance" relative="path" replace />;

  return (
    <section className={s.settings} aria-label="设置">
      <aside className={s.sidebar}>
        <div className={s.sidebarTop}>
          <Button variant="subtle" size="sm" className={s.backBtn} onClick={onBack}>
            <Icon icon={ArrowLeft01Icon} size={14} />
            {snapshot.view.status === 'empty' ? '返回首页' : '返回工作台'}
          </Button>
        </div>
        <nav className={s.nav} aria-label="设置分区">
          <span className={s.navGroup}>偏好设置</span>
          {SECTIONS.map((item) => {
            const active = item.id === current.id;
            return (
              <Button
                key={item.id}
                className={s.navItem}
                aria-current={active ? 'page' : undefined}
                data-active={active || undefined}
                onClick={() => void navigate('../' + item.id, { relative: 'path' })}
              >
                <Icon icon={item.icon} size={15} />
                <span>{item.label}</span>
              </Button>
            );
          })}
        </nav>
        <footer className={s.sidebarFoot}>
          <Icon icon={Film01Icon} size={13} />
          <span>Linetest · 本地工作台</span>
        </footer>
      </aside>

      <div className={s.main}>
        <div className={s.dragStrip} aria-hidden="true" />
        <div className={s.scroll}>
          <div className={s.content} aria-labelledby="settings-section">
            <header className={s.sectionHead}>
              <h2 id="settings-section">{current.label}</h2>
              <p>{current.subtitle}</p>
            </header>

            {tab === 'appearance' && (
              <div className={s.stack}>
                <div className={s.themeGrid} role="group" aria-label="主题预览选择">
                  {THEME_CARDS.map((card) => {
                    const active = card.value !== 'system' && snapshot.uiTheme === card.value;
                    return (
                      <Button
                        key={card.value}
                        className={s.themeCard}
                        data-active={active || undefined}
                        onClick={() => void send({ type: 'set_ui_theme', uiTheme: card.value })}
                      >
                        <div className={s.themeThumb}>
                          {card.value === 'system' ? (
                            <div className={s.splitThumb}>
                              <div className={s.splitHalf}>
                                <ThemeMiniPreview mode="dark" />
                              </div>
                              <div className={s.splitHalf}>
                                <ThemeMiniPreview mode="light" />
                              </div>
                            </div>
                          ) : (
                            <ThemeMiniPreview mode={card.value} />
                          )}
                        </div>
                        <div className={s.themeMeta}>
                          <div className={s.themeTitleRow}>
                            <Icon icon={card.icon} size={13} />
                            <strong>{card.label}</strong>
                            {active && (
                              <span className={s.activeMark} aria-hidden="true">
                                <Icon icon={CheckmarkCircle02Icon} size={14} />
                              </span>
                            )}
                          </div>
                          <small>{card.desc}</small>
                        </div>
                      </Button>
                    );
                  })}
                </div>

                <div className={s.card}>
                  <div className={s.row}>
                    <div className={s.rowCopy}>
                      <strong>工作台界面模式</strong>
                      <small>外观只影响工作台。预览和导出的成片配色由作品主题决定。</small>
                    </div>
                    <ThemeSwitcher theme={snapshot.uiTheme} send={send} />
                  </div>
                </div>
              </div>
            )}

            {tab === 'agent' && <AgentPanel mode="settings" snapshot={snapshot} send={send} />}

            {tab === 'export' && (
              <div className={s.stack}>
                <div className={s.card}>
                  <div className={s.cardHead}>
                    <strong>本地确定性导出</strong>
                    <Badge tone="accent">逐帧渲染</Badge>
                  </div>
                  <p className={s.cardDesc}>
                    在工作台选择「导出 MP4」，按选定的画幅、分辨率和帧率逐帧渲染，编码为 H.264 MP4。
                  </p>
                  <div className={s.specGrid}>
                    {EXPORT_SPECS.map((spec) => (
                      <div key={spec.label} className={s.specItem}>
                        <span>{spec.label}</span>
                        <strong>{spec.value}</strong>
                      </div>
                    ))}
                  </div>
                </div>

                <div className={s.shortcutStack}>
                  <h3 className={s.groupHeading}>工作台快捷键</h3>
                  {SHORTCUT_GROUPS.map((group) => (
                    <div key={group.title} className={s.card}>
                      <strong className={s.subTitle}>{group.title}</strong>
                      <dl className={s.shortcutList}>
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
            )}

            {tab === 'plugins' && (
              <div className={s.stack}>
                {(snapshot.plugins.length > 0
                  ? snapshot.plugins
                  : [
                      {
                        id: 'openai_speech',
                        name: 'OpenAI 兼容语音（TTS / ASR）',
                        kind: 'speech' as const,
                        description:
                          '接入 OpenAI 或任意兼容服务（如本地 Kokoro / Whisper）生成高品质旁白音频与词级时间戳。',
                        enabled: false,
                        configured: false,
                        publicSettings: {},
                        hasSecret: false,
                        tools: [],
                      },
                      {
                        id: 'local_media_library',
                        name: '本地素材库检索',
                        kind: 'media_source' as const,
                        description:
                          '指定本机常用素材文件夹，自动向右侧 ACP 智能体挂载 search_media_library 只读检索工具。',
                        enabled: false,
                        configured: false,
                        publicSettings: {},
                        hasSecret: false,
                        tools: [],
                      },
                    ]
                ).map((plugin) => (
                  <PluginConfigCard key={plugin.id} plugin={plugin} send={send} />
                ))}

                <ul className={s.pluginGrid}>
                  {FUTURE_PLUGIN_SLOTS.map((slot) => (
                    <li key={slot.name} className={s.pluginCard}>
                      <div className={s.pluginHead}>
                        <span className={s.pluginIcon}>
                          <Icon icon={slot.icon} size={16} />
                        </span>
                        <strong>{slot.name}</strong>
                        <Badge>待开放</Badge>
                      </div>
                      <p>{slot.desc}</p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

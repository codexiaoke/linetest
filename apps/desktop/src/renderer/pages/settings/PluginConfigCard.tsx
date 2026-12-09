import { useRef, useState } from 'react';
import { Image02Icon, Layers01Icon, Mic01Icon, SparklesIcon } from '@hugeicons/core-free-icons';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { Badge, Button, Disclosure, FieldLabel, Icon, Switch, TextField } from '../../shared/ui';
import type { Send } from '../../shared/model';
import s from './SettingsPage.module.css';
import f from './SettingsForms.module.css';

const PLUGIN_KINDS = {
  speech: Mic01Icon,
  media_source: Image02Icon,
  generative_media: SparklesIcon,
  scene_pack: Layers01Icon,
};

const PLUGIN_COPY: Record<string, { title: string; summary: string }> = {
  openai_image_gen: {
    title: 'AI 配图生成',
    summary: '根据画面描述自动生成插图',
  },
  pexels_stock_media: {
    title: 'Pexels 免费素材',
    summary: '搜索免版权高清图片与视频',
  },
  local_media_library: {
    title: '本地素材文件夹',
    summary: '检索电脑里已有的图片与视频',
  },
  openai_speech: {
    title: '语音转字幕对齐',
    summary: '为口播录音自动生成字幕时间戳',
  },
  mcp_speech: {
    title: '本地语音克隆 (MCP)',
    summary: '连接本机运行的语音克隆服务',
  },
};

/** 扩展配置卡：默认折叠表单，必填项前置、技术项收纳在高级参数内，密钥框保持空白。 */
export function PluginConfigCard({
  plugin,
  send,
}: {
  plugin: WorkbenchSnapshot['plugins'][number];
  send: Send;
}) {
  const [expanded, setExpanded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const secret = useRef<HTMLInputElement>(null);
  const canConfigure = [
    'mcp_speech',
    'openai_speech',
    'local_media_library',
    'openai_image_gen',
    'pexels_stock_media',
  ].includes(plugin.id);

  const copy = PLUGIN_COPY[plugin.id];
  const displayName = copy?.title ?? plugin.name;
  const displaySummary = copy?.summary ?? plugin.description;

  const apiKey = (
    <FieldLabel>
      API Key
      <TextField
        ref={secret}
        name="apiKey"
        type="password"
        autoComplete="new-password"
        placeholder={plugin.hasSecret ? '已保存，留空沿用' : '粘贴 API Key'}
      />
    </FieldLabel>
  );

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
        if (secret.current) secret.current.value = '';
        setSavedNotice(true);
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <article className={s.card}>
      <div className={f.pluginHead}>
        <div className={s.headingWithIcon}>
          <span className={s.iconTile}>
            <Icon icon={PLUGIN_KINDS[plugin.kind]} size={18} />
          </span>
          <div>
            <div className={s.cardHead}>
              <strong>{displayName}</strong>
              {plugin.enabled && (
                <Badge tone={plugin.configured ? 'accent' : 'warning'}>
                  {plugin.configured ? '已启用' : '待填写密钥'}
                </Badge>
              )}
            </div>
            {displaySummary && <p className={s.cardDesc}>{displaySummary}</p>}
          </div>
        </div>
        <div className={f.pluginControls}>
          {canConfigure && (
            <Button
              size="sm"
              variant="subtle"
              aria-expanded={expanded}
              onClick={() => setExpanded((prev) => !prev)}
            >
              {expanded ? '收起' : '配置'}
            </Button>
          )}
          <Switch
            aria-label={'启用 ' + displayName}
            checked={plugin.enabled}
            disabled={saving}
            onChange={(checked) => {
              if (checked && !plugin.configured && canConfigure) setExpanded(true);
              void send({
                type: 'configure_plugin',
                pluginId: plugin.id,
                enabled: checked,
                settings: {},
              });
            }}
          />
        </div>
      </div>

      {canConfigure && expanded && (
        <form
          className={f.pluginForm}
          onSubmit={(e) => {
            e.preventDefault();
            void submitSettings(e.currentTarget, plugin.enabled);
          }}
        >
          {plugin.id === 'pexels_stock_media' ? (
            <>
              {apiKey}
              <Disclosure title="高级参数">
                <div className={f.optionalGrid}>
                  <FieldLabel>
                    接口地址（可选）
                    <TextField
                      name="baseUrl"
                      type="url"
                      defaultValue={plugin.publicSettings.baseUrl ?? ''}
                      placeholder="https://api.pexels.com"
                    />
                  </FieldLabel>
                </div>
              </Disclosure>
            </>
          ) : plugin.id === 'openai_image_gen' ? (
            <>
              {apiKey}
              <Disclosure title="高级参数">
                <div className={`${f.fieldGrid} ${f.optionalGrid}`}>
                  <FieldLabel>
                    接口地址（可选）
                    <TextField
                      name="baseUrl"
                      type="url"
                      defaultValue={plugin.publicSettings.baseUrl ?? ''}
                      placeholder="https://api.openai.com/v1"
                    />
                  </FieldLabel>
                  <FieldLabel>
                    模型
                    <TextField
                      name="model"
                      defaultValue={plugin.publicSettings.model ?? ''}
                      placeholder="gpt-image-1"
                    />
                  </FieldLabel>
                  <FieldLabel>
                    图片尺寸
                    <TextField
                      name="size"
                      defaultValue={plugin.publicSettings.size ?? ''}
                      placeholder="1024x1024"
                    />
                  </FieldLabel>
                </div>
              </Disclosure>
            </>
          ) : plugin.id === 'openai_speech' ? (
            <>
              {apiKey}
              <Disclosure title="高级参数">
                <div className={`${f.fieldGrid} ${f.optionalGrid}`}>
                  <FieldLabel>
                    接口地址（可选）
                    <TextField
                      name="baseUrl"
                      defaultValue={plugin.publicSettings.baseUrl ?? ''}
                      placeholder="https://api.openai.com/v1"
                    />
                  </FieldLabel>
                  <FieldLabel>
                    模型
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
              </Disclosure>
            </>
          ) : plugin.id === 'mcp_speech' ? (
            <>
              <div className={f.fieldGrid}>
                <FieldLabel>
                  启动命令
                  <TextField
                    name="command"
                    defaultValue={plugin.publicSettings.command ?? ''}
                    placeholder="/path/to/venv/bin/python"
                  />
                </FieldLabel>
                <FieldLabel>
                  脚本与参数
                  <TextField
                    name="args"
                    defaultValue={plugin.publicSettings.args ?? ''}
                    placeholder="/path/to/tts_mcp_server.py"
                  />
                </FieldLabel>
                <FieldLabel>
                  工具名
                  <TextField
                    name="toolName"
                    defaultValue={plugin.publicSettings.toolName ?? ''}
                    placeholder="generate_voiceover"
                  />
                </FieldLabel>
              </div>
              <Disclosure title="高级参数">
                <div className={`${f.fieldGrid} ${f.optionalGrid}`}>
                  <FieldLabel>
                    音频处理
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
                    随机种子（可选）
                    <TextField
                      name="seed"
                      defaultValue={plugin.publicSettings.seed ?? ''}
                      placeholder="留空随机"
                    />
                  </FieldLabel>
                </div>
              </Disclosure>
            </>
          ) : (
            <FieldLabel>
              素材文件夹路径
              <TextField
                name="libraryDir"
                defaultValue={plugin.publicSettings.libraryDir ?? ''}
                placeholder="/Users/你的用户名/Movies/素材"
              />
            </FieldLabel>
          )}
          <div className={f.formActions}>
            {savedNotice && (
              <span className={f.savedHint} role="status">
                已保存
              </span>
            )}
            <Button type="submit" size="sm" variant="primary" disabled={saving}>
              保存
            </Button>
          </div>
        </form>
      )}
    </article>
  );
}

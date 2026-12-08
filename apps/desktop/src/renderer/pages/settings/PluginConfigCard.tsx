import { useRef, useState } from 'react';
import { Image02Icon, Layers01Icon, Mic01Icon, SparklesIcon } from '@hugeicons/core-free-icons';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { Badge, Button, FieldLabel, Icon, Switch, TextField } from '../../shared/ui';
import type { Send } from '../../shared/model';
import s from './SettingsPage.module.css';
import f from './SettingsForms.module.css';

const PLUGIN_KINDS = {
  speech: Mic01Icon,
  media_source: Image02Icon,
  generative_media: SparklesIcon,
  scene_pack: Layers01Icon,
};

/** 配置页只展示宿主公开的参数，密钥字段始终使用空白密码框。 */
export function PluginConfigCard({
  plugin,
  send,
}: {
  plugin: WorkbenchSnapshot['plugins'][number];
  send: Send;
}) {
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const secret = useRef<HTMLInputElement>(null);
  const readOnly = plugin.kind === 'scene_pack';
  const canConfigure = [
    'mcp_speech',
    'openai_speech',
    'local_media_library',
    'openai_image_gen',
    'pexels_stock_media',
  ].includes(plugin.id);
  const statuses = {
    disabled: { tone: 'default', label: '未启用' },
    pending: { tone: 'warning', label: '待填参数' },
    enabled: { tone: 'accent', label: '已启用' },
  } as const;
  let status: (typeof statuses)[keyof typeof statuses] = statuses.disabled;
  if (plugin.enabled) status = plugin.configured ? statuses.enabled : statuses.pending;
  const apiKey = (
    <FieldLabel>
      API Key
      <TextField
        ref={secret}
        name="apiKey"
        type="password"
        autoComplete="new-password"
        placeholder={plugin.hasSecret ? '已保存，留空沿用' : '输入 API Key'}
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
              <strong>{plugin.name}</strong>
              {plugin.id === 'cosmic_scifi_pack' && <Badge>内置</Badge>}
              <Badge tone={status.tone}>{status.label}</Badge>
            </div>
            {plugin.description && <p className={s.cardDesc}>{plugin.description}</p>}
          </div>
        </div>
        {!readOnly && (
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
        )}
      </div>
      {plugin.tools.length > 0 && (
        <div className={f.toolTags}>
          <span>ACP 工具</span>
          {plugin.tools.map((tool) => (
            <code key={tool}>{tool}</code>
          ))}
        </div>
      )}
      {!readOnly && canConfigure && (
        <form
          className={f.pluginForm}
          onSubmit={(e) => {
            e.preventDefault();
            void submitSettings(e.currentTarget, plugin.enabled);
          }}
        >
          {plugin.id === 'mcp_speech' ? (
            <div className={f.fieldGrid}>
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
            <div className={f.fieldGrid}>
              <FieldLabel>
                Base URL
                <TextField
                  name="baseUrl"
                  defaultValue={plugin.publicSettings.baseUrl ?? ''}
                  placeholder="https://api.openai.com/v1"
                />
              </FieldLabel>
              {apiKey}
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
          ) : plugin.id === 'openai_image_gen' ? (
            <div className={f.fieldGrid}>
              <FieldLabel>
                API Base URL
                <TextField
                  name="baseUrl"
                  type="url"
                  defaultValue={plugin.publicSettings.baseUrl ?? ''}
                  placeholder="https://api.openai.com/v1"
                />
              </FieldLabel>
              <FieldLabel>
                模型
                <TextField name="model" defaultValue={plugin.publicSettings.model ?? ''} />
              </FieldLabel>
              <FieldLabel>
                分辨率
                <TextField
                  name="size"
                  defaultValue={plugin.publicSettings.size ?? ''}
                  placeholder="1024x1024"
                />
              </FieldLabel>
              {apiKey}
            </div>
          ) : plugin.id === 'pexels_stock_media' ? (
            <div className={f.fieldGrid}>
              <FieldLabel>
                API Base URL
                <TextField
                  name="baseUrl"
                  type="url"
                  defaultValue={plugin.publicSettings.baseUrl ?? ''}
                  placeholder="https://api.pexels.com"
                />
              </FieldLabel>
              {apiKey}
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
          <div className={f.formActions}>
            {savedNotice && (
              <span className={f.savedHint} role="status">
                已保存至本地 config.json
              </span>
            )}
            <Button type="submit" size="sm" variant="primary" disabled={saving}>
              保存配置
            </Button>
          </div>
        </form>
      )}
    </article>
  );
}

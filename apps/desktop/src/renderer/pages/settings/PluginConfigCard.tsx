import { useRef, useState } from 'react';
import { Image02Icon, Layers01Icon, Mic01Icon, SparklesIcon } from '@hugeicons/core-free-icons';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../shared/model';
import { Badge, Button, Icon, Switch } from '../../shared/ui';
import { PluginConfigFields } from './sections/PluginConfigFields';
import f from './SettingsForms.module.css';
import s from './SettingsPage.module.css';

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
    summary: '按画幅搜索高清图片与视频',
  },
  wikimedia_commons_media: {
    title: 'Wikimedia 公共参考图',
    summary: '免密钥搜索历史照片、人物、地图和科普图片，查看作者与许可出处',
  },
  local_media_library: {
    title: '本地素材文件夹',
    summary: '检索电脑里已有的图片与视频',
  },
};

const CONFIGURABLE_PLUGINS = new Set([
  'local_media_library',
  'openai_image_gen',
  'pexels_stock_media',
]);

function readFormSettings(form: HTMLFormElement): Record<string, string> {
  const settings: Record<string, string> = {};
  for (const [key, value] of new FormData(form).entries()) {
    if (typeof value === 'string') settings[key] = value;
  }
  return settings;
}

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
  const canConfigure = CONFIGURABLE_PLUGINS.has(plugin.id);

  const copy = PLUGIN_COPY[plugin.id];
  const displayName = copy?.title ?? plugin.name;
  const displaySummary = copy?.summary ?? plugin.description;
  const readyLabel = plugin.id === 'wikimedia_commons_media' ? '免密钥已就绪' : '已启用';

  async function submitSettings(form: HTMLFormElement, enabled: boolean) {
    if (saving) return;
    setSaving(true);
    setSavedNotice(false);
    try {
      const ok = await send({
        type: 'configure_plugin',
        pluginId: plugin.id,
        enabled,
        settings: readFormSettings(form),
      });
      if (ok) {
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
                  {plugin.configured ? readyLabel : '待填写密钥'}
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
          <PluginConfigFields plugin={plugin} secretRef={secret} />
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

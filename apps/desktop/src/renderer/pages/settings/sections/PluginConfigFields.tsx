import type { RefObject } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { Disclosure, FieldLabel, TextField } from '../../../shared/ui';
import f from '../SettingsForms.module.css';

type PluginSummary = WorkbenchSnapshot['plugins'][number];

function ApiKeyField({
  secretRef,
  hasSecret,
}: {
  secretRef: RefObject<HTMLInputElement | null>;
  hasSecret: boolean;
}) {
  return (
    <FieldLabel>
      API Key
      <TextField
        ref={secretRef}
        name="apiKey"
        type="password"
        autoComplete="new-password"
        placeholder={hasSecret ? '已保存，留空沿用' : '粘贴 API Key'}
      />
    </FieldLabel>
  );
}

/** 按扩展类型渲染对应的配置输入项，密钥框始终保持空白不回填。 */
export function PluginConfigFields({
  plugin,
  secretRef,
}: {
  plugin: PluginSummary;
  secretRef: RefObject<HTMLInputElement | null>;
}) {
  if (plugin.id === 'pexels_stock_media') {
    return (
      <>
        <ApiKeyField secretRef={secretRef} hasSecret={plugin.hasSecret} />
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
    );
  }
  if (plugin.id === 'openai_image_gen') {
    return (
      <>
        <ApiKeyField secretRef={secretRef} hasSecret={plugin.hasSecret} />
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
    );
  }
  return (
    <FieldLabel>
      素材文件夹路径
      <TextField
        name="libraryDir"
        defaultValue={plugin.publicSettings.libraryDir ?? ''}
        placeholder="/Users/你的用户名/Movies/素材"
      />
    </FieldLabel>
  );
}

import { useState } from 'react';
import { Button } from '../../../shared/ui';
import type { ResourcePanelProps } from '../model/types';
import { ExportPackDialog } from './ExportPackDialog';
import { useTemplateRequest } from './useTemplateRequest';
import s from './TemplatePackToolbar.module.css';

/** 导入与导出走原生文件选择器，工具栏只消费目录和宿主反馈。 */
export function TemplatePackToolbar({
  templates,
  send,
  templateNotice,
}: Pick<ResourcePanelProps, 'templates' | 'send' | 'templateNotice'>) {
  const [exporting, setExporting] = useState(false);
  const { busy, error, run } = useTemplateRequest(send);
  const hasPersonal = [templates.components, templates.styleKits, templates.blueprints].some(
    (items) => items.some((item) => item.source === 'user'),
  );
  return (
    <div className={s.toolbar}>
      <div className={s.row}>
        <Button
          variant="subtle"
          size="xs"
          disabled={busy}
          onClick={() => run({ type: 'import_template_pack' })}
        >
          {busy ? '正在导入…' : '导入 .ltpack'}
        </Button>
        <Button
          variant="subtle"
          size="xs"
          disabled={busy || !hasPersonal}
          title={hasPersonal ? undefined : '先保存个人模板后再导出'}
          onClick={() => setExporting(true)}
        >
          导出 .ltpack
        </Button>
      </div>
      {templateNotice && (
        <div role="status" className={s.notice}>
          {templateNotice}
        </div>
      )}
      {error && (
        <div role="alert" className={s.error}>
          {error}
        </div>
      )}
      {exporting && (
        <ExportPackDialog templates={templates} send={send} close={() => setExporting(false)} />
      )}
    </div>
  );
}

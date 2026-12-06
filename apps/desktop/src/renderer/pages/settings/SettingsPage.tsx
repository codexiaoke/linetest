import { Button, SegmentedControl, ThemeSwitcher } from '../../shared/ui';
import { Navigate, useParams, useNavigate } from 'react-router';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../shared/model';

import { AgentPanel } from '../../features/agent';
import s from './SettingsPage.module.css';

const sections = [
  ['appearance', '外观主题'],
  ['agent', '智能体通道'],
  ['export', '导出与快捷键'],
  ['plugins', '扩展插件'],
] as const;
const shortcuts = [
  ['⌘/Ctrl+Z', '撤销'],
  ['⌘/Ctrl+Shift+Z', '重做'],
  ['Space', '播放或暂停'],
  ['← / →', '上一帧或下一帧'],
];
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
  const current = sections.find(([id]) => id === tab);
  if (!current) return <Navigate to="../appearance" relative="path" replace />;
  return (
    <section className={s.settings} aria-label="设置">
      <header>
        <h1>设置</h1>
        <Button variant="subtle" onClick={onBack}>
          {snapshot.view.status === 'empty' ? '返回首页' : '返回工作台'}
        </Button>
      </header>
      <nav aria-label="设置分区">
        <SegmentedControl
          vertical
          label="设置页面"
          value={current[0]}
          options={sections.map(([value, label]) => ({ value, label }))}
          onChange={(id) => void navigate('../' + id, { relative: 'path' })}
        />
      </nav>
      <section className={s.content} aria-labelledby="settings-section">
        <h2 id="settings-section">{current[1]}</h2>
        {tab === 'appearance' && (
          <>
            <ThemeSwitcher theme={snapshot.uiTheme} send={send} />
            <p>外观只影响工作台。预览和导出的成片配色由作品主题决定。</p>
          </>
        )}
        {tab === 'agent' && <AgentPanel mode="settings" snapshot={snapshot} send={send} />}
        {tab === 'export' && (
          <>
            <p>在工作台选择「导出 MP4」，按选定的画幅、分辨率和帧率逐帧渲染，编码为 H.264 MP4。</p>
            <h3>工作台快捷键</h3>
            <dl>
              {shortcuts.map(([key, action]) => (
                <div key={key}>
                  <dt>{action}</dt>
                  <dd>
                    <kbd>{key}</kbd>
                  </dd>
                </div>
              ))}
            </dl>
          </>
        )}
        {tab === 'plugins' && (
          <>
            <p>
              第 2 阶段计划通过 <code>@linetest/plugin-sdk</code> 接入以下扩展，目前尚未开放安装。
            </p>
            <ul>
              {['素材源', '生成模型', '语音对齐', '视觉原语包'].map((slot) => (
                <li key={slot}>{slot}</li>
              ))}
            </ul>
          </>
        )}
      </section>
    </section>
  );
}

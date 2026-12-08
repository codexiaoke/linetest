import { useContext, useEffect, useMemo, useState } from 'react';
import { activeTake, type ClipView } from '../../shared/model';
import { SceneBridgeContext } from '../../shared/state';
import { Button, Dialog, TextArea } from '../../shared/ui';
import s from './ClipSourceDialog.module.css';

interface ClipSourceDialogProps {
  clip: ClipView;
  editable: boolean;
  close: () => void;
}

/**
 * 双击时间轴片段后弹出的源码 / 结构查看窗：
 * - 对 `custom_scene` 片段直接读取并展示原始 TypeScript/JavaScript 源码，支持一键复制与（非锁定正式文件）在线编译保存热刷新；
 * - 对其他片段展示当前候选的结构化 JSON 配置，便于核对参数与时间范围。
 */
export function ClipSourceDialog({ clip, editable, close }: ClipSourceDialogProps) {
  const bridge = useContext(SceneBridgeContext);
  const take = activeTake(clip);
  const payload = take?.payload;
  const isCustomScene = payload?.kind === 'custom_scene';
  const scenePath = isCustomScene ? payload.path : undefined;
  const runtime = isCustomScene ? (payload.runtime ?? 'svg') : undefined;
  const canEditScene = Boolean(
    isCustomScene &&
    scenePath &&
    !scenePath.startsWith('scenes/.staging/') &&
    editable &&
    !clip.locks.locked &&
    bridge,
  );

  const fallbackJson = useMemo(
    () =>
      JSON.stringify(
        {
          id: clip.id,
          title: clip.title,
          range: clip.range,
          transform: clip.transform,
          activeTake: take,
          effects: clip.effects,
        },
        null,
        2,
      ),
    [clip, take],
  );

  const [source, setSource] = useState<string>(() => (isCustomScene ? '' : fallbackJson));
  const [draft, setDraft] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(isCustomScene);
  const [editing, setEditing] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [notice, setNotice] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null);

  useEffect(() => {
    setEditing(false);
    setNotice(null);
    setCopied(false);
    if (!isCustomScene || !scenePath) {
      setSource(fallbackJson);
      setDraft(fallbackJson);
      setLoading(false);
      return;
    }
    if (!bridge) {
      setSource('');
      setLoading(false);
      setNotice({ tone: 'error', text: '当前环境未连接源码读取桥' });
      return;
    }
    let active = true;
    setLoading(true);
    const pending = bridge.readCustomSceneSource(scenePath);
    if (!pending) {
      setLoading(false);
      setNotice({ tone: 'error', text: '宿主暂不支持读取自定义画面源码' });
      return;
    }
    void pending.then(
      (text) => {
        if (!active) return;
        setSource(text);
        setDraft(text);
        setLoading(false);
      },
      (error: unknown) => {
        if (!active) return;
        setLoading(false);
        setNotice({
          tone: 'error',
          text: error instanceof Error ? error.message : String(error),
        });
      },
    );
    return () => {
      active = false;
    };
  }, [bridge, isCustomScene, scenePath, fallbackJson]);

  const lines = useMemo(() => (source ? source.split('\n') : []), [source]);

  const handleCopy = async () => {
    const text = editing ? draft : source;
    if (!text) return;
    try {
      await navigator.clipboard?.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setNotice({ tone: 'error', text: '复制失败，请手动选中代码复制' });
    }
  };

  const handleSave = async () => {
    if (!bridge || !scenePath) return;
    setSaving(true);
    setNotice(null);
    try {
      await bridge.saveCustomSceneSource(scenePath, draft);
      setSource(draft);
      setEditing(false);
      setNotice({ tone: 'ok', text: '源码已校验保存并刷新预览画布' });
    } catch (error: unknown) {
      setNotice({
        tone: 'error',
        text: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSaving(false);
    }
  };

  const dialogTitle = isCustomScene
    ? `画面源码 · ${clip.title || clip.id}`
    : `片段定义 · ${clip.title || clip.id}`;

  return (
    <Dialog title={dialogTitle} close={close} size="wide">
      <div className={s.meta}>
        <div className={s.badges}>
          <span className={s.tag}>
            {isCustomScene ? `custom_scene · ${runtime}` : (payload?.kind ?? 'clip')}
          </span>
          {scenePath && <span className={s.path}>{scenePath}</span>}
          {!loading && <span className={s.stats}>{lines.length} 行</span>}
        </div>
        <div className={s.actions}>
          <Button onClick={() => void handleCopy()} disabled={loading || !source}>
            {copied ? '已复制' : isCustomScene ? '复制源码' : '复制 JSON'}
          </Button>
          {canEditScene && !editing && (
            <Button
              onClick={() => {
                setDraft(source);
                setNotice(null);
                setEditing(true);
              }}
              disabled={loading}
            >
              编辑源码
            </Button>
          )}
          {editing && (
            <>
              <Button
                onClick={() => {
                  setDraft(source);
                  setEditing(false);
                  setNotice(null);
                }}
                disabled={saving}
              >
                取消
              </Button>
              <Button variant="primary" onClick={() => void handleSave()} disabled={saving}>
                {saving ? '校验保存中…' : '保存并刷新'}
              </Button>
            </>
          )}
        </div>
      </div>

      {notice && (
        <div className={s.status} data-tone={notice.tone} role="status">
          {notice.text}
        </div>
      )}

      {loading ? (
        <div className={s.status}>正在读取源码…</div>
      ) : editing ? (
        <TextArea
          className={s.editor}
          aria-label="编辑自定义画面源码"
          spellCheck={false}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
      ) : (
        <div className={s.viewer} data-testid="clip-source-viewer">
          <div className={s.codeGrid} role="region" aria-label="源码内容">
            {lines.map((line, index) => (
              <div key={index} style={{ display: 'contents' }}>
                <span className={s.lineNum}>{index + 1}</span>
                <span className={s.lineText}>{line || ' '}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </Dialog>
  );
}

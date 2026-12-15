import { useContext, useEffect, useMemo, useState } from 'react';
import { userError, activeTake, type ClipView, type Send } from '../../shared/model';
import { SceneBridgeContext } from '../../shared/state';
import { Button, Dialog } from '../../shared/ui';
import { SaveComponentTemplateDialog } from './templates/SaveComponentTemplateDialog';
import s from './ClipSourceDialog.module.css';

interface ClipSourceDialogProps {
  clip: ClipView;
  send?: Send;
  editable?: boolean;
  close: () => void;
}

function useSceneSource(clip: ClipView) {
  const payload = activeTake(clip)?.payload;
  const scene = payload?.kind === 'custom_scene' ? payload : undefined;
  const scenePath = scene?.path;
  const bridge = useContext(SceneBridgeContext);
  const [source, setSource] = useState('');
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState<boolean>(false);
  const [notice, setNotice] = useState<{ tone: 'error'; text: string } | null>(null);

  useEffect(() => {
    setNotice(null);
    setCopied(false);
    setSource('');
    if (!scenePath) return;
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
        setLoading(false);
      },
      (error: unknown) => {
        if (!active) return;
        setLoading(false);
        setNotice({
          tone: 'error',
          text: userError(error),
        });
      },
    );
    return () => {
      active = false;
    };
  }, [bridge, scenePath]);

  const lines = useMemo(() => (source ? source.split('\n') : []), [source]);

  const handleCopy = async () => {
    if (!source) return;
    try {
      await navigator.clipboard.writeText(source);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setNotice({ tone: 'error', text: '复制失败，请手动选中代码复制' });
    }
  };

  return { scene, source, loading, copied, notice, lines, handleCopy };
}

/** 自定义画面只读查看和复制源码，修改由导演提交候选。 */
export function ClipSourceDialog({ clip, close, send, editable }: ClipSourceDialogProps) {
  const [saving, setSaving] = useState(false);
  const { scene, source, loading, copied, notice, lines, handleCopy } = useSceneSource(clip);
  const save = editable ? send : undefined;
  if (!scene) return null;
  if (saving && save)
    return <SaveComponentTemplateDialog clip={clip} send={save} close={() => setSaving(false)} />;
  const dialogTitle = `画面源码 · ${clip.title || '自定义画面'}`;

  return (
    <Dialog title={dialogTitle} close={close} size="wide">
      <div className={s.meta}>
        <div className={s.badges}>
          <span className={s.tag}>custom_scene · {scene.runtime ?? 'svg'}</span>
          {!loading && <span className={s.stats}>{lines.length} 行</span>}
        </div>
        <div className={s.actions}>
          <Button onClick={() => void handleCopy()} disabled={loading || !source}>
            {copied ? '已复制' : '复制源码'}
          </Button>
          {save && (
            <Button variant="primary" onClick={() => setSaving(true)}>
              存为画件模板
            </Button>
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

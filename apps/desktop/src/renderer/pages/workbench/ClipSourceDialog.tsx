import { useContext, useEffect, useMemo, useState } from 'react';
import { activeTake, type ClipView } from '../../shared/model';
import { SceneBridgeContext } from '../../shared/state';
import { Button, Dialog } from '../../shared/ui';
import s from './ClipSourceDialog.module.css';

interface ClipSourceDialogProps {
  clip: ClipView;
  close: () => void;
}

/** 自定义画面只读查看和复制源码，修改由导演提交候选。 */
export function ClipSourceDialog({ clip, close }: ClipSourceDialogProps) {
  const bridge = useContext(SceneBridgeContext);
  const payload = activeTake(clip)?.payload;
  const scenePath = payload?.kind === 'custom_scene' ? payload.path : undefined;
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
          text: error instanceof Error ? error.message : String(error),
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

  if (payload?.kind !== 'custom_scene') return null;
  const dialogTitle = `画面源码 · ${clip.title || clip.id}`;

  return (
    <Dialog title={dialogTitle} close={close} size="wide">
      <div className={s.meta}>
        <div className={s.badges}>
          <span className={s.tag}>custom_scene · {payload.runtime ?? 'svg'}</span>
          <span className={s.path}>{scenePath}</span>
          {!loading && <span className={s.stats}>{lines.length} 行</span>}
        </div>
        <div className={s.actions}>
          <Button onClick={() => void handleCopy()} disabled={loading || !source}>
            {copied ? '已复制' : '复制源码'}
          </Button>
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

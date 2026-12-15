import { useCallback, useRef, useState } from 'react';
import type { CanvasSelectionContext } from '@linetest/contracts';
import { frameImage } from '../../../features/preview';
import { viewport, type Audition } from '../../../shared/model';

/** 管理画布临时框选截图与音轨试听静音/独奏状态。 */
export function useWorkbenchCanvasState() {
  const [selection, setSelection] = useState<CanvasSelectionContext>();
  const [capturing, setCapturing] = useState(false);
  const [audition, setAudition] = useState<Audition>(() => new Map());
  const captureSeq = useRef(0);

  const clearSelection = useCallback(() => {
    captureSeq.current++;
    setSelection(undefined);
    setCapturing(false);
  }, []);

  const attach = useCallback(async (ctx: CanvasSelectionContext, svg: string) => {
    const version = ++captureSeq.current;
    setSelection(ctx);
    setCapturing(true);
    const image = await frameImage(svg, viewport(ctx.aspectRatio));
    if (version === captureSeq.current) {
      setCapturing(false);
      if (image) setSelection({ ...ctx, image });
    }
  }, []);

  const toggleAudition = useCallback((id: string, field: 'muted' | 'solo') => {
    setAudition((current) => {
      const track = current.get(id);
      const next = new Map(current);
      next.set(id, { ...track, [field]: !track?.[field] });
      return next;
    });
  }, []);

  return { selection, capturing, clearSelection, attach, audition, toggleAudition };
}

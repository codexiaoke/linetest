import { useEffectEvent, useLayoutEffect, useState, type ComponentProps } from 'react';
import { sceneDocument } from '../scene-document';

// 同源仅供父窗口向空文档注册已解码字库。禁止脚本、子页、表单、外部资源和基址覆盖。
const shell = sceneDocument('').replace(
  '<head>',
  `<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; form-action 'none'">`,
);

/** 只在禁脚本的子文档内写入成片，复用同一槽的字体集合和布局环境。 */
export function FilmBuffer({
  faces,
  svg,
  ready,
  ...props
}: ComponentProps<'iframe'> & { faces: FontFace[]; svg: string; ready: () => void }) {
  const [target, setTarget] = useState<Document>();
  const onReady = useEffectEvent(ready);
  useLayoutEffect(() => {
    if (!target) return;
    target.body.innerHTML = svg;
    target.body.getBoundingClientRect();
    let active = true;
    // 持久文档不再触发整页 load，切换前也要等内嵌位图解码结束。
    const images = Array.from(target.images, (image) => image.decode());
    for (const node of target.querySelectorAll('image')) {
      const href = node.getAttribute('href') ?? node.getAttribute('xlink:href');
      if (!href) continue;
      const image = target.createElement('img');
      image.src = href;
      images.push(image.decode());
    }
    void Promise.allSettled([target.fonts.ready, ...images]).then(() => {
      if (active) onReady();
    });
    return () => {
      active = false;
    };
  }, [target, svg]);
  return (
    <iframe
      {...props}
      sandbox="allow-same-origin"
      srcDoc={shell}
      onLoad={(event) => {
        const doc = event.currentTarget.contentDocument;
        if (doc?.URL !== 'about:srcdoc') return;
        for (const face of faces) doc.fonts.add(face);
        setTarget(doc);
      }}
    />
  );
}

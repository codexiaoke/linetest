// 宿主按逐帧内容生成 SVG 定义的命名空间。只有定义和引用同时改名才等价，
// 不能把正文、作者的 id、媒体地址或其他图层中的数字一起忽略。
function frameShell(html: string) {
  const start = html.indexOf('<style>@scope ([data-lt-scene=');
  const end = html.lastIndexOf('</div></foreignObject>');
  if (
    start < 0 ||
    end < start ||
    html.indexOf('<foreignObject') !== html.lastIndexOf('<foreignObject')
  )
    return;
  const head = html.slice(0, start);
  const namespace = /<defs><radialGradient id="(lt[a-z0-9]+l)glow"/.exec(head)?.[1];
  if (!namespace || html.includes(namespace, start)) return;
  const stable = head
    .replaceAll('id="' + namespace, 'id="lt-')
    .replaceAll('fill="url(#' + namespace, 'fill="url(#lt-');
  return stable + html.slice(end);
}

function cameraNodes(root: ParentNode) {
  const camera = root.querySelector('[data-lt-scene] > [data-lt-camera]');
  if (!camera) return;
  const sheet = camera.previousSibling;
  const content = camera.firstChild;
  if (!(sheet instanceof HTMLStyleElement) || sheet.previousSibling || camera.nextSibling) return;
  if (!(content instanceof HTMLElement) || !content.hasAttribute('data-lt-content')) return;
  const pointer = content.nextSibling;
  if (
    pointer &&
    (!(pointer instanceof SVGSVGElement) ||
      !pointer.hasAttribute('data-lt-pointer') ||
      pointer.nextSibling)
  )
    return;
  return { camera, sheet, content, pointer, style: camera.getAttribute('style') ?? '' };
}

// 停在同一坐标时，插值进度仍逐帧变化。只折叠相同像素端点、相同权重的宿主公式。
// 锚点、按压缩放、点击波纹等任一项变化都保留，不能用位置近似判定静帧。
function pointerKey(pointer: SVGSVGElement | null) {
  return pointer?.outerHTML.replaceAll(
    /calc\(([-.\d]+px) \* \(1 - ([.\de-]+)\) \+ \1 \* \2\)/g,
    '$1',
  );
}

/** 只为单个倾斜镜头准备增量提交。准备期不改动已挂载的节点，未命中时仍整帧挂载。 */
export function prepareCameraCommit(scene: HTMLElement, previous: string, html: string) {
  // 作者内容也能使用 perspective；只有宿主镜头倾斜才值得提前解析整份文档。
  if (!/<div data-lt-camera="" style="[^"]*transform:perspective\(/.test(html)) return;
  const shell = frameShell(html);
  if (!shell || shell !== frameShell(previous)) return;
  const staged = document.createElement('template');
  staged.innerHTML = html;
  const next = cameraNodes(staged.content);
  const old = cameraNodes(scene);
  if (
    !old ||
    !next ||
    !next.style.includes('transform:perspective(') ||
    !old.content.isEqualNode(next.content)
  )
    return;
  const sameSheet = old.sheet.isEqualNode(next.sheet);
  // 仅换指针内容或样式时保留整帧重绘。布局舍入可能抵消位移，局部变更不一定触发 paint。
  if (old.style === next.style && Boolean(old.pointer) === Boolean(next.pointer)) {
    if (sameSheet && pointerKey(old.pointer) === pointerKey(next.pointer)) return false;
    return;
  }
  return () => {
    if (!sameSheet) old.sheet.textContent = next.sheet.textContent;
    old.camera.setAttribute('style', next.style);
    old.pointer?.remove();
    if (next.pointer) old.camera.append(next.pointer);
  };
}

import {
  ContainerTemplateSchemas,
  formatSceneTemplateHeader,
  TICKS_PER_SECOND,
  type ContainerTemplateId,
  type VideoToolInput,
} from '@linetest/contracts';
import { containerLayout } from '@linetest/scene-runtime';
import { z } from 'zod';

const labels = {
  overlay_phone_mockup: '手机样机',
  overlay_laptop_mockup: '笔记本样机',
  overlay_split_screen: '分屏对比',
  overlay_picture_in_picture: '画中画',
};

const device = `
  const { x, y, width: w, height: h } = screens[0];
  const phone = id === 'overlay_phone_mockup';
  const u = phone ? w / 486 : w / 1408;
  const radius = phone && props.rounded ? 48*u : 0;
  const rim = (phone ? 18 : 26)*u;
  const top = phone ? rim : 38*u;
  const outer = radius + rim;
  // 取成片明暗两色间的浅色段，上下轻微明暗变化保留金属质感。
  const {r,g:green,b} = ctx.motion.hexToRgb(theme.background);
  const dark = .2126*r+.7152*green+.0722*b < 128;
  const metal = light => ctx.motion.mixHex(theme.background,theme.foreground,dark ? light : 1-light);
  const shell = g.createLinearGradient(0,y-top,0,y+h+rim);
  shell.addColorStop(0,metal(.9));
  shell.addColorStop(1,metal(.68));
  g.save();
  g.shadowColor = theme.background;
  g.shadowBlur = 55*u;
  g.shadowOffsetY = 30*u;
  panel(x-rim,y-top,w+2*rim,h+top+rim,outer,shell);
  g.restore();
  panel(x-rim+4*u,y-top+4*u,w+2*rim-8*u,h+top+rim-8*u,outer-4*u,theme.background);
  if (phone) {
    panel(x-rim-3*u,y+h*.22,4*u,62*u,2*u,shell);
    panel(x-rim-3*u,y+h*.31,4*u,62*u,2*u,shell);
    panel(x+w+rim-u,y+h*.28,4*u,96*u,2*u,shell);
    openScreen(screens[0],radius);
    if (props.notch) {
      panel(x+w*.34,y-12*u,w*.32,44*u,21*u,theme.background);
      panel(x+w*.43,y+9*u,w*.14,5*u,3*u,shell);
      panel(x+w*.595,y+7*u,9*u,9*u,5*u,metal(.54));
    }
  } else {
    panel(x+w/2-6*u,y-24*u,12*u,12*u,6*u,metal(.54));
    const base = y+h+rim-5*u;
    const overhang = (height > width ? 68 : 154)*u;
    const plate = g.createLinearGradient(0,base,0,base+47*u);
    plate.addColorStop(0,metal(.94));
    plate.addColorStop(1,metal(.76));
    panel(x-overhang,base,w+2*overhang,47*u,[4*u,4*u,44*u,44*u],plate);
    panel(x+w*.41,base,w*.18,12*u,[0,0,10*u,10*u],metal(.7));
    openScreen(screens[0],0);
  }`;

const split = `
  const u = Math.min(width,height)/1080;
  const [first,second] = screens;
  if (props.divider) {
    if (first.y !== second.y)
      panel(first.x, second.y-14*u, first.width, 4*u, 2*u, theme.accent);
    else panel(second.x-14*u, first.y, 4*u, first.height, 2*u, theme.accent);
  }
  screens.forEach((box,i) => {
    openScreen(box,props.divider ? 22*u : 0);
    const label = i ? props.secondLabel : props.firstLabel;
    if (!label) return;
    g.font = '600 '+32*u+'px '+theme.fontFamily;
    g.textBaseline = 'middle';
    const w = Math.min(box.width-48*u,g.measureText(label).width+56*u);
    panel(box.x+24*u,box.y+24*u,w,62*u,14*u,theme.background);
    panel(box.x+38*u,box.y+40*u,5*u,30*u,2*u,theme.accent);
    g.fillStyle = theme.foreground;
    g.fillText(label,box.x+55*u,box.y+56*u,w-56*u);
  });`;

const inset = `
  const {x,y,width:w,height:h} = screens[1];
  const u = Math.min(width,height)/1080;
  // 外沿必须包住素材矩形四角，避免方形素材从圆角描边外露出。
  panel(x-14*u,y-14*u,w+28*u,h+28*u,34*u,theme.background);
  panel(x-8*u,y-8*u,w+16*u,h+16*u,28*u,theme.accent);
  openScreen(screens[1],20*u);`;

/** 制卡时固化两套洞口，任意顺序抽帧都只按当前像素尺寸缩放，不再测量素材。 */
export function buildContainerTemplate(
  id: ContainerTemplateId,
  props?: Readonly<VideoToolInput<'propose_custom_scene'>['props']>,
) {
  const checked = ContainerTemplateSchemas[id].safeParse(props ?? {}, {
    error: z.locales.zhCN().localeError,
  });
  if (!checked.success) throw new Error('素材容器参数无效：' + z.prettifyError(checked.error));
  const defaultProps = checked.data as VideoToolInput<'propose_custom_scene'>['props'];
  const layout = containerLayout(id, defaultProps);
  const pip = id === 'overlay_picture_in_picture';
  const body = {
    overlay_phone_mockup: device,
    overlay_laptop_mockup: device,
    overlay_split_screen: split,
    overlay_picture_in_picture: inset,
  }[id];
  const code = `${formatSceneTemplateHeader(id)}
const id = '${id}';
const layout = ${JSON.stringify(layout)};
function screenBoxes({width,height}) {
  return layout[height > width ? '9:16' : '16:9'].map(box => ({
    x: box.x*width, y: box.y*height, width: box.width*width, height: box.height*height
  }));
}
export function measureElements(ctx) {
  return screenBoxes(ctx).slice(${pip ? 1 : 0}).map((box,i) => ({
    id: id+'-screen-'+i, box, opaqueBackdrop:false
  }));
}
export function renderFrame(ctx) {
  ctx.clear();
  const {ctx2d:g,width,height,theme,props} = ctx;
  const screens = screenBoxes(ctx);
  function panel(x,y,w,h,r,fill) {
    g.beginPath();
    g.roundRect(x,y,w,h,r);
    g.fillStyle = fill;
    g.fill();
  }
  function openScreen(box,radius) {
    g.save();
    g.globalCompositeOperation = 'destination-out';
    panel(box.x,box.y,box.width,box.height,radius,theme.foreground.slice(0,7));
    g.restore();
  }
  g.save();
  ${
    pip
      ? ''
      : `g.fillStyle = theme.background;
  g.fillRect(0,0,width,height);
  const glow = g.createRadialGradient(width*.5,height*.4,0,width*.5,height*.4,Math.max(width,height)*.64);
  glow.addColorStop(0,theme.accent);
  glow.addColorStop(1,theme.background);
  g.globalAlpha = .27;
  g.fillStyle = glow;
  g.fillRect(0,0,width,height);
  g.globalAlpha = 1;`
  }
  ${body}
  g.restore();
}
`;
  return {
    meta: {
      id,
      label: labels[id],
      category: 'overlay',
      durationTicks: 5 * TICKS_PER_SECOND,
      runtime: 'canvas2d',
    } as const,
    code,
    defaultProps,
    layout,
  };
}

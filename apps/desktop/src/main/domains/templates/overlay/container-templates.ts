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
  // 中性钛银金属外壳与深黑内边框不随浅色/高饱和主题染偏色，亮银外沿与底座保留硬件层次。
  const shell = g.createLinearGradient(x-rim,y-top,x+w+rim,y+h+rim);
  shell.addColorStop(0,'#dcdfe3');
  shell.addColorStop(.5,'#c4c7cd');
  shell.addColorStop(1,'#a8acb3');
  const innerBezel = '#0c0f15';
  g.save();
  g.shadowColor = 'rgba(0,0,0,0.48)';
  g.shadowBlur = 58*u;
  g.shadowOffsetY = 28*u;
  panel(x-rim,y-top,w+2*rim,h+top+rim,outer,shell);
  g.restore();
  panel(x-rim+4*u,y-top+4*u,w+2*rim-8*u,h+top+rim-8*u,Math.max(0,outer-4*u),innerBezel);
  g.strokeStyle = 'rgba(255,255,255,0.42)';
  g.lineWidth = 1.5*u;
  g.beginPath();
  g.roundRect(x-rim+1*u,y-top+1*u,w+2*rim-2*u,h+top+rim-2*u,outer);
  g.stroke();
  if (phone) {
    panel(x-rim-3.5*u,y+h*.21,4*u,62*u,2*u,'#b8bcc3');
    panel(x-rim-3.5*u,y+h*.30,4*u,62*u,2*u,'#b8bcc3');
    panel(x+w+rim-.5*u,y+h*.27,4*u,96*u,2*u,'#b8bcc3');
    openScreen(screens[0],radius);
    if (props.notch) {
      // 灵动岛胶囊悬浮于屏幕顶部安全区内，替代旧式平顶刘海。
      const dw = w*.33, dh = 34*u, dx = x+(w-dw)/2, dy = y+6*u;
      panel(dx,dy,dw,dh,dh/2,'#090b10');
      panel(dx+dw*.72,dy+dh*.32,12*u,12*u,6*u,'#1b2538');
      panel(dx+dw*.745,dy+dh*.39,4.5*u,4.5*u,2.5*u,'#4b7bd9');
    }
  } else {
    panel(x+w/2-6*u,y-24*u,12*u,12*u,6*u,'#2e3748');
    panel(x+w/2-2.5*u,y-20.5*u,5*u,5*u,2.5*u,'#4b7bd9');
    const base = y+h+rim-5*u;
    const overhang = (height > width ? 68 : 154)*u;
    const plate = g.createLinearGradient(0,base,0,base+48*u);
    plate.addColorStop(0,'#e4e5e7');
    plate.addColorStop(.5,'#d1d3d6');
    plate.addColorStop(1,'#b8babf');
    panel(x-overhang,base,w+2*overhang,48*u,[4*u,4*u,44*u,44*u],plate);
    panel(x+w*.41,base,w*.18,12*u,[0,0,10*u,10*u],'#a9acb2');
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
    g.font = '700 '+30*u+'px '+theme.fontFamily+',"PingFang SC","Noto Sans CJK SC",sans-serif';
    g.textBaseline = 'middle';
    const w = Math.min(box.width-48*u,g.measureText(label).width+62*u);
    g.save();
    g.globalAlpha = .88;
    panel(box.x+22*u,box.y+22*u,w,58*u,16*u,theme.surface || theme.background);
    g.restore();
    g.strokeStyle = 'rgba(255,255,255,0.22)';
    g.lineWidth = 1.5*u;
    g.beginPath();
    g.roundRect(box.x+22*u,box.y+22*u,w,58*u,16*u);
    g.stroke();
    panel(box.x+36*u,box.y+36*u,6*u,30*u,3*u,theme.accent);
    g.fillStyle = theme.foreground;
    g.fillText(label,box.x+54*u,box.y+52*u,w-60*u);
  });`;

const inset = `
  const {x,y,width:w,height:h} = screens[1];
  const u = Math.min(width,height)/1080;
  const shape = props.shape || 'rounded';
  const frameBg = theme.surface || theme.background;
  g.save();
  g.shadowColor = 'rgba(0,0,0,0.42)';
  g.shadowBlur = 32*u;
  g.shadowOffsetY = 12*u;
  // 外壳严格包住素材矩形四角，确保方形画面不从圆角或圆形描边外漏出。
  if (shape === 'circle') {
    const cx = x + w / 2, cy = y + h / 2, r = Math.min(w, h) / 2 - 4*u;
    panel(x-14*u,y-14*u,w+28*u,h+28*u,38*u,frameBg);
    g.restore();
    g.strokeStyle = 'rgba(255,255,255,0.22)';
    g.lineWidth = 1.8*u;
    g.beginPath();
    g.roundRect(x-14*u,y-14*u,w+28*u,h+28*u,38*u);
    g.stroke();
    g.beginPath();
    g.arc(cx,cy,r+6*u,0,Math.PI*2);
    g.fillStyle = theme.accent;
    g.fill();
    g.save();
    g.globalCompositeOperation = 'destination-out';
    g.beginPath();
    g.arc(cx,cy,r,0,Math.PI*2);
    g.fillStyle = theme.foreground.slice(0,7);
    g.fill();
    g.restore();
  } else {
    const pad = shape === 'portrait_card' ? 12*u : 14*u;
    const outerR = shape === 'portrait_card' ? 34*u : 34*u;
    const innerR = shape === 'portrait_card' ? 24*u : 22*u;
    panel(x-pad,y-pad,w+2*pad,h+2*pad,outerR,frameBg);
    g.restore();
    panel(x-6*u,y-6*u,w+12*u,h+12*u,innerR+4*u,theme.accent);
    openScreen(screens[1],innerR);
  }`;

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
  const glow = g.createRadialGradient(width*.5,height*.38,0,width*.5,height*.38,Math.max(width,height)*.66);
  glow.addColorStop(0,theme.accent);
  glow.addColorStop(1,theme.background);
  g.globalAlpha = .24;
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

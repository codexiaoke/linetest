import { TRANSITIONS } from '../../../shared/model';
import { GalleryCard } from '../components/GalleryCard';
import s from '../components/GalleryCard.module.css';
import { TransitionPreviewIcon } from '../components/TransitionPreviewIcon';
import type { ResourcePanelProps } from '../model/types';

type TransitionKind = keyof typeof TRANSITIONS;

const DESCRIPTIONS = {
  cut: '直接切到下一镜',
  fade: '两段画面交叠渐变',
  push: '新画面推走前一镜',
  slide: '新画面滑入覆盖',
  wipe: '沿边缘揭开下一镜',
  whip_pan: '快速甩动时切换',
  zoom_dissolve: '缩放中渐变换镜',
  dip_black: '先暗下再亮起',
  dip_white: '渐白后显出下一镜',
  light_leak: '暖光掠过画面',
  blur_dissolve: '失焦后逐渐清晰',
  film_flash: '闪光瞬间换镜',
  zoom_through: '镜头同向穿屏衔接',
  coarse_cut: '逐级像素粗化后无重影硬切',
  split_seam: '沿中缝弧形拉开露出原生后镜',
  moving_bands: '按行列条带错峰滑入换画',
  semantic_morph: '让相同元素平滑变形',
};

const TRANSITION_GROUPS: readonly { title: string; kinds: readonly TransitionKind[] }[] = [
  { title: '基础过渡', kinds: ['fade', 'cut'] },
  {
    title: '动势切换',
    kinds: ['push', 'slide', 'wipe', 'whip_pan', 'zoom_through', 'split_seam', 'moving_bands'],
  },
  {
    title: '电影感转场',
    kinds: [
      'zoom_dissolve',
      'dip_black',
      'dip_white',
      'light_leak',
      'blur_dissolve',
      'film_flash',
      'coarse_cut',
    ],
  },
  { title: '语义衔接', kinds: ['semantic_morph'] },
];

/** 各类转场既可点击交给导演，也可直接拖放到时间轴相邻两段交界处。 */
export function TransitionsTab(props?: Partial<ResourcePanelProps>) {
  const editable = (props?.view?.status ?? 'base') === 'base';
  return (
    <>
      {TRANSITION_GROUPS.map((group) => (
        <div key={group.title} className={s.section}>
          <h3>{group.title}</h3>
          <div className={s.library}>
            {group.kinds.map((kind) => (
              <GalleryCard
                suffix="转场"
                key={kind}
                kind={kind}
                label={TRANSITIONS[kind]}
                description={DESCRIPTIONS[kind]}
                dragPayload={editable ? { kind: 'transition', transitionKind: kind } : undefined}
              >
                <TransitionPreviewIcon kind={kind} />
              </GalleryCard>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}

import s from './BrandLogo.module.css';

const BRAND_ARC =
  'M 14.61 2.24 A 10.1 10.1 0 0 1 21.76 14.61 A 1.27 1.27 0 0 1 19.29 13.95 A 7.55 7.55 0 0 0 13.95 4.71 A 1.27 1.27 0 0 1 14.61 2.24 Z';
const BRAND_KEYFRAME =
  'M 11.33 7.77 Q 12 7.1 12.67 7.77 L 16.23 11.33 Q 16.9 12 16.23 12.67 L 12.67 16.23 Q 12 16.9 11.33 16.23 L 7.77 12.67 Q 7.1 12 7.77 11.33 Z M 11.68 10.07 Q 12 9.75 12.32 10.07 L 13.93 11.68 Q 14.25 12 13.93 12.32 L 12.32 13.93 Q 12 14.25 11.68 13.93 L 10.07 12.32 Q 9.75 12 10.07 11.68 Z';

/** Linetest「三弧镂空关键帧」品牌矢量徽记，仅使用 currentColor 以兼容明暗双主题与状态切换。 */
export function BrandMark({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d={BRAND_ARC} />
      <path transform="rotate(120 12 12)" d={BRAND_ARC} />
      <path transform="rotate(240 12 12)" d={BRAND_ARC} />
      <path fillRule="evenodd" clipRule="evenodd" d={BRAND_KEYFRAME} />
    </svg>
  );
}

export function BrandLogo() {
  return (
    <span className={s.brand}>
      <span className={s.brandMark}>
        <BrandMark size={17} />
      </span>
      Linetest
    </span>
  );
}

import s from './BrandLogo.module.css';

/** Linetest 方案 A「时轨光标」品牌矢量徽记，仅消费语义主题变量以兼容明暗双主题与状态切换。 */
export function BrandMark({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      xmlns="http://www.w3.org/2000/svg"
    >
      {/* 上轨辅助片段 */}
      <rect x="3.5" y="6.8" width="6.2" height="2.6" rx="1.3" fill="currentColor" opacity="0.34" />
      <rect x="11.2" y="6.8" width="9.3" height="2.6" rx="1.3" fill="currentColor" opacity="0.2" />
      {/* 中轨高亮主成片 */}
      <rect x="6" y="10.8" width="14.5" height="3.8" rx="1.9" fill="var(--ui-accent)" />
      {/* 下轨音频片段 */}
      <rect x="3.5" y="16" width="10.5" height="2.4" rx="1.2" fill="currentColor" opacity="0.28" />
      <rect x="15.4" y="16" width="5.1" height="2.4" rx="1.2" fill="currentColor" opacity="0.18" />
      {/* 贯穿全轨的播放头竖线与指针帽 */}
      <rect x="8.3" y="4.8" width="1.8" height="15.4" rx="0.9" fill="currentColor" />
      <path
        d="M6.8 3.6 C6.8 3.1 7.2 2.7 7.7 2.7 H10.7 C11.2 2.7 11.6 3.1 11.6 3.6 V4.9 L9.2 6.8 L6.8 4.9 Z"
        fill="currentColor"
      />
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

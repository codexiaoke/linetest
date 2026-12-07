import type { ReactNode } from 'react';

/** 各 ACP 通道的极简矢量徽标，跟随工作台主题语义色，不硬编码固定色值。 */
export function ProviderGlyph({ id, size = 15 }: { id: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {GLYPHS[id] ?? GLYPHS.custom}
    </svg>
  );
}

const GLYPHS: Record<string, ReactNode> = {
  auto: (
    <>
      <path d="M9 2.5 10.6 7l4.9 2-4.9 1.9L9 15.5l-1.6-4.6L2.5 9l4.9-2L9 2.5Z" />
    </>
  ),
  codex: (
    <>
      <circle cx="9" cy="9" r="6.2" />
      <path d="M6.4 7.2 4.7 9l1.7 1.8M11.6 7.2 13.3 9l-1.7 1.8M9.8 6.4 8.2 11.6" />
    </>
  ),
  pi: (
    <>
      <path d="M3.5 5.2h11" strokeWidth="1.7" />
      <path d="M6.6 5.4v7.6c0 .8-.5 1.4-1.3 1.6M11.4 5.4v6.6c0 1.4.6 2.2 1.8 2.2" />
    </>
  ),
  gemini: (
    <>
      <path
        d="M9 2.2c.6 3.7 3.1 6.2 6.8 6.8-3.7.6-6.2 3.1-6.8 6.8-.6-3.7-3.1-6.2-6.8-6.8 3.7-.6 6.2-3.1 6.8-6.8Z"
        fill="currentColor"
        fillOpacity=".16"
      />
    </>
  ),
  claude: (
    <>
      <path d="M9 2.5v13M2.5 9h13M4.4 4.4l9.2 9.2M13.6 4.4l-9.2 9.2" />
    </>
  ),
  opencode: (
    <>
      <rect x="2.8" y="3.5" width="12.4" height="11" rx="2.4" />
      <path d="M6.2 7.4 8 9l-1.8 1.6M9.6 10.6h2.2" />
    </>
  ),
  custom: (
    <>
      <rect x="3" y="3" width="12" height="12" rx="3" />
      <path d="M6.5 9h5M9 6.5v5" />
    </>
  ),
};

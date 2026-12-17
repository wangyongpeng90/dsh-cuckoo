import type { SVGProps } from 'react';

/** cuckoo 小鸟轮廓，用作管理页的品牌标识；尺寸和颜色由外层 Icon / CSS 决定。 */
export function CuckooBirdIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      <path d="M4 14c0-4 3.6-6.5 7.5-6.5 2 0 3.6.6 4.6 1.6" />
      <path d="M16.1 9.1 21 7l-1.6 4.2c.2 4.2-3 7.3-7.4 7.3-4.2 0-7-2.4-7-5.5" />
      <circle cx="15.6" cy="10.4" r="0.9" fill="currentColor" stroke="none" />
      <path d="M9 20.5 8 22M13 20.5 12.4 22" />
    </svg>
  );
}

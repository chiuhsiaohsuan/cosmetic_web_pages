import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/** A circle as a path (so every icon is a list of paths). */
const o = (cx: number, cy: number, r: number) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;

/**
 * 側邊小卡片 icons (後台 › 前台展示, schema 059): thin line drawings on a 24 × 24 grid, in the site's ink colour.
 * The names are stored in storefront_blocks.icon; the server accepts the same list (services/storefront.js ICONS).
 */
export const STOREFRONT_ICONS: Record<string, { label: string; paths: string[] }> = {
  chat: { label: '客服對話', paths: ['M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H10l-4.5 3.5V17H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z', 'M8 11h.01M12 11h.01M16 11h.01'] },
  truck: { label: '配送', paths: ['M3 6h11v10H3z', 'M14 9h4l3 3.5V16h-7', o(7, 17.5, 1.6), o(17, 17.5, 1.6)] },
  gift: { label: '禮物', paths: ['M4 11h16v9H4z', 'M3 7.5h18V11H3z', 'M12 7.5V20', 'M12 7.5C10.5 4.5 7 4 7 6s3 1.5 5 1.5c2 0 5 .5 5-1.5s-3.5-1.5-5 1.5'] },
  leaf: { label: '植萃', paths: ['M5 19C5 11 11 5 20 4c0 9-6 15-14 15z', 'M5 19l8.5-8.5'] },
  flower: { label: '花卉', paths: [o(12, 8.5, 2), 'M12 6.5c-1-3 2-3 2-1M12 6.5c1-3-2-3-2-1', 'M14 8.5c3-1 3 2 1 2M10 8.5c-3-1-3 2-1 2', 'M12 10.5c-1 3 2 3 2 1M12 10.5c1 3-2 3-2 1', 'M12 12.5V21', 'M12 17c-2.5 0-4.5-1.2-4.5-3.2 2.5 0 4.5 1.2 4.5 3.2z'] },
  sparkle: { label: '亮點', paths: ['M11 3l1.8 5.2L18 10l-5.2 1.8L11 17l-1.8-5.2L4 10l5.2-1.8z', 'M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z'] },
  drop: { label: '保養', paths: ['M12 3c3.6 4.6 6 7.8 6 11a6 6 0 0 1-12 0c0-3.2 2.4-6.4 6-11z', 'M9.5 14.5a2.5 2.5 0 0 0 2.5 2.5'] },
  clock: { label: '時間', paths: [o(12, 12, 9), 'M12 7v5l3.2 2'] },
  calendar: { label: '預約', paths: ['M4 6h16v14H4z', 'M4 10h16', 'M8 3.5v4M16 3.5v4', 'M8.5 14h2M13.5 14h2M8.5 17h2'] },
  phone: { label: '電話', paths: ['M6.5 3.5h3l1.8 4.6-2.3 1.4a11 11 0 0 0 5.5 5.5l1.4-2.3 4.6 1.8v3a2 2 0 0 1-2.2 2A16 16 0 0 1 4.5 5.7a2 2 0 0 1 2-2.2z'] },
  mail: { label: '信件', paths: ['M3 6h18v12H3z', 'M3.5 6.5L12 13l8.5-6.5'] },
  pin: { label: '門市位置', paths: ['M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z', o(12, 10, 2.5)] },
  store: { label: '門市', paths: ['M3.5 9L5 4h14l1.5 5z', 'M5 9v11h14V9', 'M10 20v-6h4v6'] },
  tag: { label: '優惠', paths: ['M3 12.5V4h8.5L21 13.5 13.5 21z', o(7.5, 8.5, 1.5)] },
  percent: { label: '折扣', paths: ['M5.5 18.5l13-13', o(7.5, 7.5, 2.3), o(16.5, 16.5, 2.3)] },
  heart: { label: '心意', paths: ['M12 20s-8-4.8-8-10.5A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 8 2.5C20 15.2 12 20 12 20z'] },
  star: { label: '推薦', paths: ['M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z'] },
  shield: { label: '安心保障', paths: ['M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z', 'M8.5 12l2.5 2.5 4.5-5'] },
  box: { label: '包裝', paths: ['M3 7.5L12 3.5l9 4-9 4z', 'M3 7.5v9.5l9 4 9-4V7.5', 'M12 11.5V21'] },
  cup: { label: '茶飲', paths: ['M4 9h13v4.5a6 6 0 0 1-6 6h-1a6 6 0 0 1-6-6z', 'M17 10h1.5a2.5 2.5 0 0 1 0 5H17', 'M8 3.5c-.8 1 .8 2 0 3M11.5 3.5c-.8 1 .8 2 0 3'] },
};
export const STOREFRONT_ICON_NAMES = Object.keys(STOREFRONT_ICONS);

/** One of STOREFRONT_ICONS, drawn at the size of its box in the current text colour. An unknown name draws nothing. */
@Component({
  selector: 'app-sf-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true' },
  template: `
    @if (paths().length) {
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" focusable="false">
        @for (d of paths(); track $index) { <path [attr.d]="d" /> }
      </svg>
    }
  `,
  styles: [`:host { display: inline-flex; width: 24px; height: 24px; } svg { width: 100%; height: 100%; }`],
})
export class StorefrontIcon {
  readonly name = input('');
  readonly paths = computed(() => STOREFRONT_ICONS[this.name()]?.paths ?? []);
}

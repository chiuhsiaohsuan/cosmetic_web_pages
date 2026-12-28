import { Component, input } from '@angular/core';
const PATHS = {
  overview: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  orders: 'M8 3H5v18h14V3h-3 M9 2h6v4H9z M8 11h8 M8 16h5',
  products: 'M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10 M8 4l9 5',
  members:
    'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M18 8a4 4 0 0 1 0 8 M22 21v-2a4 4 0 0 0-3-3 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  points: 'M12 2l3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z',
  mall: 'M3 8h18v13H3z M2 4h20v4H2z M12 4v17 M12 4H8a2 2 0 1 1 2-2l2 2h4a2 2 0 1 0-2-2z',
  articles: 'M14 2H4v20h16V8z M14 2v6h6 M8 13h8 M8 17h6',
  news: 'M3 11v4h4l12 5V6L7 11z M7 15l2 7h4l-3-6 M22 10v6',
  banners: 'M3 3h18v18H3z M3 16l5-5 5 5 3-3 5 5 M9 7h.01',
  categories: 'M3 5h6l2 3h10v13H3z M3 8V5 M7 12h10 M7 16h6',
  readiness: 'M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M17 13v8 M13 17h8',
  arrow: 'M5 12h14 M14 7l5 5-5 5',
  external: 'M14 3h7v7 M21 3L10 14 M10 3H3v18h18v-7',
  search: 'M21 21l-5-5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  menu: 'M3 6h18 M3 12h18 M3 18h18',
  close: 'M6 6l12 12 M18 6L6 18',
  chevron: 'M9 5l7 7-7 7',
  check: 'M5 12l4 4L19 6',
  promotions: 'M20 12l-8 8-9-9V3h8z M7.5 7.5h.01',
  tiers: 'M6 3h12l3 6-9 12L3 9l3-6z M3 9h18 M9 3l3 6 3-6',
  coupons: 'M3 7h18v4a2 2 0 0 0 0 4v4H3v-4a2 2 0 0 0 0-4z M15 7v12',
  chat: 'M5.07 15.5A8 8 0 1 1 8 18.43L3.5 20.5z M8 11.5h.01 M12 11.5h.01 M16 11.5h.01',
  help: 'M12 17h.01 M9 9a3 3 0 1 1 5 2c-2 1-2 2-2 3 M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
};
export type AdminIconName = keyof typeof PATHS;
@Component({
  selector: 'app-admin-icon',
  template: `<svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path [attr.d]="paths[name()]" />
  </svg>`,
  styles: [
    ':host{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;flex-shrink:0}svg{width:100%;height:100%}',
  ],
})
export class AdminIcon {
  name = input<AdminIconName>('overview');
  readonly paths = PATHS;
}

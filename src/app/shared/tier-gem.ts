import { Component } from '@angular/core';

/** 會員等級的鑽石圖示 (白鑽 / 藍鑽 / 紅鑽): a cut diamond drawn in the text colour, so the tier class sets its colour. */
@Component({
  selector: 'app-tier-gem',
  template: `<svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true" focusable="false">
    <path d="M6.5 3.5h11l4.5 6-10 11.5L2 9.5z" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round" />
    <path d="M2 9.5h20M10 3.5 8 9.5l4 11.5 4-11.5-2-6M8 9.5l4-6 4 6" fill="none" stroke="#fff" stroke-opacity=".7" stroke-width="1.1" stroke-linejoin="round" />
  </svg>`,
  styles: `:host { display: inline-flex; vertical-align: -0.14em; line-height: 1; }`,
})
export class TierGem {}

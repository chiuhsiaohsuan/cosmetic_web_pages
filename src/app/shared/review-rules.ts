import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { HelpTip } from './help-tip';

/**
 * 「?」 beside 顧客評論 / 商品評論: the 評論規則, including that reviewers may have been given points (評論送點數,
 * schema 095), so a rewarded review is disclosed where reviews are read.
 */
@Component({
  selector: 'app-review-rules',
  imports: [RouterLink, HelpTip],
  template: `<app-help-tip heading="評論規則" [lines]="lines"><a routerLink="/review-policy" target="_blank">查看完整評論刊登規範</a></app-help-tip>`,
  styles: ':host { display: contents; } a { color: #2f6b43; text-decoration: underline; }',
})
export class ReviewRules {
  readonly lines = [
    '只有購買過商品的會員可以評論，每筆訂單的每項商品一則。',
    '評分送出後立即計入；心得與照片審核通過後才會刊登。',
    '點數活動期間，會員送出評分可獲得點數；心得或照片審核通過後，可再獲得點數。因此部分評論者可能獲贈點數。',
    '點數與星等高低、評論內容的好壞無關，給幾顆星都一樣。',
  ];
}

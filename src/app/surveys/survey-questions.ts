import { Component, input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Answers, ChoiceAnswer, SurveyQuestion } from './survey-types';

/**
 * The questions of a survey, to answer (the 填寫 page) or to try out (後台 › 問卷 › 預覽). Writes into `answers`; the
 * question whose id is `errorId` is marked with `errorText`.
 */
@Component({
  selector: 'app-survey-questions',
  imports: [FormsModule],
  template: `
    @for (q of questions(); track q.id; let i = $index) {
      @if (q.type === 'section') {
        <div class="section">
          <h3>{{ q.title }}</h3>
          @if (q.help) { <p class="help">{{ q.help }}</p> }
        </div>
      } @else {
        <fieldset class="q" [class.invalid]="errorId() === q.id" [attr.id]="'q-' + q.id" [attr.aria-invalid]="errorId() === q.id ? 'true' : null"
          [attr.aria-describedby]="errorId() === q.id ? 'q-err-' + q.id : null">
          <legend>{{ q.title }}@if (q.required) {<span class="req">必填</span>}</legend>
          @if (q.help) { <p class="help">{{ q.help }}</p> }
          @switch (q.type) {
            @case ('single') {
              <div class="choices">
                @for (o of q.config?.options ?? []; track o.id) {
                  <label class="check"><input type="radio" [name]="'q' + q.id" [value]="o.id" [(ngModel)]="choice(q).choice" /><span>{{ o.label }}</span></label>
                }
                @if (q.config?.allowOther) {
                  <label class="check other"><input type="radio" [name]="'q' + q.id" value="other" [(ngModel)]="choice(q).choice" /><span>其他：</span>
                    <input type="text" class="other-text" [name]="'q' + q.id + '-other'" maxlength="200" [(ngModel)]="choice(q).other" (focus)="choice(q).choice = 'other'" aria-label="其他（請說明）" /></label>
                }
              </div>
            }
            @case ('dropdown') {
              <select [name]="'q' + q.id" [(ngModel)]="choice(q).choice" [attr.aria-label]="q.title">
                <option [ngValue]="null">請選擇</option>
                @for (o of q.config?.options ?? []; track o.id) { <option [ngValue]="o.id">{{ o.label }}</option> }
                @if (q.config?.allowOther) { <option ngValue="other">其他</option> }
              </select>
              @if (q.config?.allowOther && choice(q).choice === 'other') {
                <input type="text" class="wide" [name]="'q' + q.id + '-other'" maxlength="200" [(ngModel)]="choice(q).other" placeholder="請說明" aria-label="其他（請說明）" />
              }
            }
            @case ('multi') {
              <p class="hint">可複選</p>
              <div class="choices">
                @for (o of q.config?.options ?? []; track o.id) {
                  <label class="check"><input type="checkbox" [checked]="picked(q, o.id!)" (change)="toggle(q, o.id!)" /><span>{{ o.label }}</span></label>
                }
                @if (q.config?.allowOther) {
                  <label class="check other"><span>其他：</span>
                    <input type="text" class="other-text" [name]="'q' + q.id + '-other'" maxlength="200" [(ngModel)]="choice(q).other" aria-label="其他（請說明）" /></label>
                }
              </div>
            }
            @case ('text') {
              <input class="wide" [type]="q.config?.format === 'email' ? 'email' : q.config?.format === 'phone' ? 'tel' : 'text'" [name]="'q' + q.id" maxlength="200"
                [attr.inputmode]="q.config?.format === 'phone' ? 'tel' : null" [attr.autocomplete]="q.config?.format === 'email' ? 'email' : q.config?.format === 'phone' ? 'tel' : null"
                [placeholder]="q.config?.format === 'phone' ? '例如 0912345678' : ''" [(ngModel)]="answers()[q.id!]" [attr.aria-label]="q.title" />
            }
            @case ('textarea') {
              <textarea class="wide" rows="4" maxlength="1000" [name]="'q' + q.id" [(ngModel)]="answers()[q.id!]" [attr.aria-label]="q.title"></textarea>
              <small class="count">{{ length(q) }} / 1000</small>
            }
            @case ('number') {
              <input class="short" type="text" inputmode="decimal" [name]="'q' + q.id" [(ngModel)]="answers()[q.id!]" [attr.aria-label]="q.title" />
              @if (q.config?.min != null || q.config?.max != null) { <small class="hint">@if (q.config?.min != null) {最小 {{ q.config?.min }}}@if (q.config?.min != null && q.config?.max != null) {、}@if (q.config?.max != null) {最大 {{ q.config?.max }}}</small> }
            }
            @case ('date') {
              <input class="short" type="date" [name]="'q' + q.id" [(ngModel)]="answers()[q.id!]" [attr.aria-label]="q.title" />
            }
            @case ('rating') {
              <div class="stars" role="radiogroup" [attr.aria-label]="q.title">
                @for (n of five; track n) {
                  <label class="star" [class.on]="score(q) != null && score(q)! >= n">
                    <input type="radio" [name]="'q' + q.id" [value]="n" [(ngModel)]="answers()[q.id!]" [attr.aria-label]="n + ' 顆星'" /><span aria-hidden="true">★</span>
                  </label>
                }
                @if (score(q) != null) { <span class="score-text">{{ score(q) }} / 5</span> }
              </div>
              @if (q.config?.low || q.config?.high) { <p class="ends five"><span>1 = {{ q.config?.low }}</span><span>5 = {{ q.config?.high }}</span></p> }
            }
            @case ('nps') {
              <div class="scale" role="radiogroup" [attr.aria-label]="q.title">
                @for (n of eleven; track n) {
                  <label class="pill"><input type="radio" [name]="'q' + q.id" [value]="n" [(ngModel)]="answers()[q.id!]" /><span>{{ n }}</span></label>
                }
              </div>
              <p class="ends"><span>0 = {{ q.config?.low || '完全不願意' }}</span><span>10 = {{ q.config?.high || '非常願意' }}</span></p>
            }
          }
          @if (errorId() === q.id && errorText()) { <p class="q-error" [attr.id]="'q-err-' + q.id" role="alert">{{ errorText() }}</p> }
        </fieldset>
      }
    }
  `,
  styles: `
    :host { display: grid; gap: 22px; }
    .section { padding-bottom: 6px; border-bottom: 2px solid #dce2d8; }
    .section h3 { margin: 0; font-size: 18px; color: #2f3b33; }
    .help { margin: 4px 0 0; color: #5d6b60; font-size: 14px; white-space: pre-wrap; }
    .q { margin: 0; padding: 0; border: 0; min-width: 0; display: grid; gap: 10px; justify-items: start; }
    .q legend { padding: 0; margin-bottom: 4px; font-weight: 600; color: #2f3b33; line-height: 1.6; }
    .q.invalid legend { color: #9b2b23; }
    .req { margin-left: 8px; padding: 1px 6px; border-radius: 4px; background: #f6e7e5; color: #9b2b23; font-size: 12px; font-weight: 500; }
    .hint { margin: 0; color: #5d6b60; font-size: 13px; }
    .choices { display: grid; gap: 10px; }
    .check { display: inline-flex; align-items: center; gap: 10px; cursor: pointer; line-height: 1.5; }
    .check input[type='radio'], .check input[type='checkbox'] { width: 18px; height: 18px; margin: 0; flex: none; }
    .other-text { min-width: 200px; }
    .check.other > span { white-space: nowrap; }
    input[type='text'], input[type='email'], input[type='tel'], input[type='date'], select, textarea {
      font: inherit; padding: 8px 12px; border: 1px solid #c8d2c6; border-radius: 8px; background: #fff; box-sizing: border-box; }
    .wide { width: 100%; max-width: 560px; }
    .short { width: 200px; }
    select { min-width: 220px; }
    textarea.wide { max-width: 100%; }
    .count { justify-self: end; color: #5d6b60; font-size: 13px; }
    .stars { display: flex; align-items: center; gap: 4px; }
    .star { position: relative; cursor: pointer; font-size: 32px; line-height: 1; color: #d5d9d2; }
    .star input { position: absolute; opacity: 0; width: 1px; height: 1px; }
    .star.on { color: #d99a2b; }
    .star input:focus-visible + span { outline: 2px solid #2f6db5; outline-offset: 2px; border-radius: 4px; }
    .score-text { margin-left: 8px; color: #5d6b60; font-size: 14px; }
    .scale { display: flex; flex-wrap: wrap; gap: 6px; }
    .pill { position: relative; display: inline-flex; }
    .pill input { position: absolute; opacity: 0; width: 1px; height: 1px; }
    .pill span { display: inline-flex; align-items: center; justify-content: center; min-width: 38px; height: 38px; padding: 0 6px; border: 1px solid #c8d2c6;
      border-radius: 8px; background: #fff; color: #2f3b33; cursor: pointer; font-weight: 600; }
    .pill input:checked + span { border-color: #4d6b57; background: #4d6b57; color: #fff; }
    .pill input:focus-visible + span { outline: 2px solid #2f6db5; outline-offset: 2px; }
    .ends { display: flex; justify-content: space-between; gap: 12px; width: 100%; max-width: 470px; margin: 0; color: #5d6b60; font-size: 13px; }
    .ends.five { max-width: 260px; }
    .q-error { margin: 0; color: #b3261e; font-size: 14px; }
    @media (max-width: 560px) { .pill span { min-width: 32px; height: 34px; } .check.other { display: flex; } .other-text { min-width: 0; flex: 1; } }
  `,
})
export class SurveyQuestionsView {
  questions = input.required<SurveyQuestion[]>();
  answers = input.required<Answers>();
  errorId = input<string | null>(null);
  errorText = input<string>('');
  readonly five = [1, 2, 3, 4, 5];
  readonly eleven = Array.from({ length: 11 }, (_, i) => i);

  choice(q: SurveyQuestion): ChoiceAnswer {
    const a = this.answers();
    if (!a[q.id!] || typeof a[q.id!] !== 'object') a[q.id!] = q.type === 'multi' ? { choices: [], other: '' } : { choice: null, other: '' };
    return a[q.id!] as ChoiceAnswer;
  }
  picked(q: SurveyQuestion, id: string) { return (this.choice(q).choices || []).includes(id); }
  toggle(q: SurveyQuestion, id: string) {
    const c = this.choice(q), list = c.choices || [];
    c.choices = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  }
  score(q: SurveyQuestion): number | null { const v = this.answers()[q.id!]; return v == null || v === '' ? null : Number(v); }
  length(q: SurveyQuestion) { const v = this.answers()[q.id!]; return typeof v === 'string' ? v.length : 0; }
}

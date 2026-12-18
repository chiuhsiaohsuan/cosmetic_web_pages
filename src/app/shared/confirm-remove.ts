import { Component, ElementRef, effect, input, output, viewChild } from '@angular/core';

/**
 * 購物車「移除商品」確認視窗 (2026-12-17): opened by the trash icon on a cart line, by − at quantity 1, and by the
 * trash icon in the header mini-cart. Shown while `name` is set; the page clears it on either answer.
 * With `canFavorite` (a member's product line) the second choice is 移入收藏 (saved to 我的收藏, then removed).
 */
@Component({
  selector: 'app-confirm-remove',
  template: `<dialog #box class="confirm-remove" aria-labelledby="confirm-remove-text" (cancel)="$event.preventDefault(); cancelled.emit()" (click)="backdrop($event)"><div class="panel">
    <button type="button" class="close" aria-label="關閉" title="關閉" (click)="cancelled.emit()">×</button>
    <p id="confirm-remove-text">確定要從購物車移除「{{ name() }}」嗎？</p>
    <div class="buttons">
      @if (canFavorite()) {
        <button type="button" class="keep" (click)="favorite.emit()">移入收藏</button>
      } @else {
        <button type="button" class="keep" (click)="cancelled.emit()">取消</button>
      }
      <button type="button" class="drop" (click)="confirmed.emit()">移除商品</button>
    </div>
  </div></dialog>`,
  styles: `
    .confirm-remove { width: min(380px, calc(100vw - 32px)); padding: 0; border: 0; border-radius: 10px; box-shadow: 0 12px 40px rgba(0,0,0,.18); color: #2f3a31; }
    .panel { position: relative; padding: 24px 22px 20px; }
    .confirm-remove::backdrop { background: rgba(0,0,0,.35); }
    .confirm-remove p { margin: 18px 0 22px; font-size: 15px; line-height: 1.7; overflow-wrap: anywhere; }
    .close { position: absolute; top: 8px; right: 8px; width: 36px; height: 36px; padding: 0; border: 0; background: transparent; font-size: 22px; line-height: 1; color: #2f3a31; cursor: pointer; }
    .buttons { display: flex; justify-content: flex-end; gap: 10px; }
    .buttons button { min-height: 40px; padding: 8px 18px; border-radius: 7px; font: inherit; font-size: 14px; cursor: pointer; }
    .keep { border: 1px solid #ced8ca; background: #fff; color: inherit; }
    .drop { border: 1px solid #34563f; background: #34563f; color: #fff; }
    .drop:hover { background: #254431; }
    button:focus-visible { outline: 2px solid #456a4f; outline-offset: 3px; }
  `,
})
export class ConfirmRemove {
  readonly name = input<string | null>(null);
  readonly canFavorite = input(false);
  readonly confirmed = output<void>();
  readonly favorite = output<void>();
  readonly cancelled = output<void>();
  private readonly box = viewChild.required<ElementRef<HTMLDialogElement>>('box');
  constructor() {
    effect(() => {
      const d = this.box().nativeElement, open = this.name() !== null;
      if (open && !d.open) d.showModal?.();
      else if (!open && d.open) d.close();
    });
  }
  /** A click on the dimmed area outside the box answers 取消. */
  backdrop(e: MouseEvent) { if (e.target === this.box().nativeElement) this.cancelled.emit(); }
}

import { Component, ElementRef, effect, signal, viewChild } from '@angular/core';

/**
 * Site-wide pop-up dialogs, used instead of the browser's alert() / confirm().
 *   await dialogs.alert('已儲存');                       // OK only
 *   if (!(await dialogs.confirm('確定刪除？', { danger: true }))) return;
 * One dialog at a time; later calls wait their turn. <app-dialog-host /> is mounted once in the app root.
 * A single site-wide instance (no injection needed, so components created directly in tests can use it too).
 */
export interface DialogOptions {
  title?: string;
  okText?: string;
  cancelText?: string;
  /** Red confirm button, for deleting or other actions that cannot be undone. */
  danger?: boolean;
}
interface Pending extends DialogOptions {
  kind: 'alert' | 'confirm';
  message: string;
  resolve: (ok: boolean) => void;
}

export class DialogService {
  readonly current = signal<Pending | null>(null);
  private queue: Pending[] = [];

  alert(message: string, options: DialogOptions = {}): Promise<void> {
    return this.open({ ...options, kind: 'alert', message }).then(() => undefined);
  }
  confirm(message: string, options: DialogOptions = {}): Promise<boolean> {
    return this.open({ ...options, kind: 'confirm', message });
  }
  /** Called by the host when the person answers. */
  close(ok: boolean) {
    const now = this.current();
    if (!now) return;
    this.current.set(this.queue.shift() ?? null);
    now.resolve(ok);
  }
  private open(d: Omit<Pending, 'resolve'>): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const item = { ...d, resolve };
      if (this.current()) this.queue.push(item);
      else this.current.set(item);
    });
  }
}

/** The one dialog queue of the site. */
export const dialogs = new DialogService();

@Component({
  selector: 'app-dialog-host',
  // A native <dialog> opened with showModal(): it goes on top of any other open modal (the admin editors use them
  // too), keeps focus inside, and Escape answers 取消.
  template: `
    <dialog #box class="dlg" [attr.role]="dialog.current()?.kind === 'confirm' ? 'alertdialog' : null"
      aria-labelledby="dlg-title" aria-describedby="dlg-message" (cancel)="cancel($event)" (click)="backdrop($event)">
      @if (dialog.current(); as d) {
        <h2 id="dlg-title">{{ d.title || (d.kind === 'confirm' ? '請確認' : '提示') }}</h2>
        <p id="dlg-message">{{ d.message }}</p>
        <div class="dlg-actions">
          @if (d.kind === 'confirm') {
            <button type="button" class="dlg-cancel" (click)="dialog.close(false)">{{ d.cancelText || '取消' }}</button>
          }
          <button type="button" class="dlg-ok" [class.danger]="d.danger" (click)="dialog.close(true)">{{ d.okText || '確定' }}</button>
        </div>
      }
    </dialog>
  `,
  styles: [`
    .dlg { box-sizing: border-box; width: min(420px, calc(100vw - 32px)); max-height: calc(100vh - 32px); overflow: auto;
      margin: auto; padding: 24px 24px 20px; border: 0; border-radius: 14px; background: #fffefb;
      box-shadow: 0 18px 48px rgba(28, 36, 30, .22); color: #2f3b30; font-family: inherit; }
    .dlg::backdrop { background: rgba(28, 36, 30, .45); }
    .dlg h2 { margin: 0 0 10px; font-size: 17px; font-weight: 600; }
    .dlg p { margin: 0 0 22px; color: #4a5547; font-size: 15px; line-height: 1.75; white-space: pre-line; overflow-wrap: anywhere; }
    .dlg-actions { display: flex; justify-content: flex-end; gap: 10px; }
    .dlg-actions button { min-width: 88px; min-height: 42px; margin: 0; padding: 0 18px; border-radius: 8px; font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; }
    .dlg-cancel { border: 1px solid #c9d3c5; background: #fff; color: #3d4a3a; }
    .dlg-cancel:hover { background: #f3f6f0; }
    .dlg-ok { border: 1px solid #3f5f47; background: #3f5f47; color: #fff; }
    .dlg-ok:hover { background: #2c4834; }
    .dlg-ok.danger { border-color: #9e2f26; background: #9e2f26; }
    .dlg-ok.danger:hover { background: #7f241d; }
    .dlg button:focus-visible { outline: 2px solid #31533c; outline-offset: 2px; }
    @media (max-width: 480px) { .dlg-actions button { flex: 1; } }
  `],
})
export class DialogHost {
  readonly dialog = dialogs;
  private readonly box = viewChild.required<ElementRef<HTMLDialogElement>>('box');
  constructor() {
    // Open / close the native dialog with the queue; the browser returns focus to where it was on close.
    effect(() => {
      const open = !!this.dialog.current(), el = this.box().nativeElement;
      if (open && !el.open) {
        if (typeof el.showModal === 'function') el.showModal(); else el.setAttribute('open', '');
        queueMicrotask(() => (el.querySelector('.dlg-ok') as HTMLButtonElement | null)?.focus());
      } else if (!open && el.open) {
        if (typeof el.close === 'function') el.close(); else el.removeAttribute('open');
      }
    });
  }
  /** Escape: 取消 for a confirmation, OK for a message. */
  cancel(e: Event) {
    e.preventDefault();
    const d = this.dialog.current();
    if (d) this.dialog.close(d.kind === 'alert');
  }
  /** A click on the dimmed area around the box closes a message (a confirmation needs an explicit answer). */
  backdrop(e: MouseEvent) {
    const d = this.dialog.current(), el = this.box().nativeElement;
    if (d?.kind !== 'alert' || e.target !== el) return;
    const r = el.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) this.dialog.close(true);
  }
}

import { Component, ElementRef, computed, inject, output, signal, viewChild } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { AdminFamily, SkuAdminApi } from '../../services/sku-admin';
import { StocktakePlan, adjustmentReason, decodeCsv, parseCsv, planStocktake, readCounts } from './stocktake';

const PAGE = 40; // the largest page the admin list API serves

/**
 * 匯入盤點結果: pick the filled-in 庫存盤點表, check the differences, then adjust the stock of the ticked options.
 * Every change goes through the normal stock adjustment (version check + movement record with the reason).
 */
@Component({
  selector: 'app-stocktake-import',
  imports: [FormsModule, DecimalPipe],
  template: `
    <button type="button" class="action-info stocktake-open" (click)="file.click()" [disabled]="busy()"
      title="選擇填好「實際盤點數量」的盤點表（CSV），確認差異後調整系統庫存">{{ busy() && !plan() ? '讀取中…' : '匯入盤點結果' }}</button>
    <input #file type="file" accept=".csv,text/csv" hidden (change)="pick($event)" />

    <dialog #box class="stocktake-dialog" (cancel)="$event.preventDefault(); close()">
      @if (plan(); as p) {
        <h2>匯入盤點結果</h2>
        @if (!results()) {
          <p class="summary">
            共讀到 {{ p.rows.length + p.skipped.length }} 列有填實際數量：需要調整 {{ changes().length }} 項、
            與系統一致 {{ p.rows.length - changes().length }} 項@if (p.skipped.length) {、無法處理 {{ p.skipped.length }} 列}。
          </p>
          @if (changes().length) {
            <label class="reason">調整原因（會記錄在每一筆庫存異動）
              <input name="reason" [(ngModel)]="reason" maxlength="100" />
            </label>
            <div class="table-wrap">
              <table>
                <thead><tr><th>調整</th><th>商品 / 規格</th><th>商品編號</th><th class="num">系統庫存</th><th class="num">實際盤點</th><th class="num">差異</th><th>說明</th></tr></thead>
                <tbody>
                  @for (r of changes(); track r.skuId) {
                    <tr [class.warn]="r.movedSinceExport">
                      <td><input type="checkbox" [checked]="picked().has(r.skuId)" (change)="toggle(r.skuId)" [attr.aria-label]="'調整 ' + r.name + ' ' + r.label" [disabled]="busy()" /></td>
                      <td>{{ r.name }}<small>{{ r.label }}</small></td>
                      <td class="code">{{ r.code }}</td>
                      <td class="num">{{ r.current | number }}</td>
                      <td class="num">{{ r.counted | number }}</td>
                      <td class="num delta" [class.down]="r.delta < 0">{{ r.delta > 0 ? '+' : '' }}{{ r.delta | number }}</td>
                      <td class="note">
                        @if (r.movedSinceExport) { <span class="flag">匯出後系統庫存已由 {{ r.exported | number }} 變為 {{ r.current | number }}（可能有新訂單或其他調整），請確認後再勾選</span> }
                        {{ r.note }}
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          } @else if (p.rows.length) {
            <p class="ok">所有填寫的數量都與目前系統庫存一致，不需要調整。</p>
          }
          @if (p.skipped.length) {
            <details class="skipped" [open]="!p.rows.length">
              <summary>無法處理的 {{ p.skipped.length }} 列</summary>
              <ul>@for (s of p.skipped; track s.line) { <li>第 {{ s.line }} 列 {{ s.code }}：{{ s.reason }}</li> }</ul>
            </details>
          }
          @if (error()) { <p class="error" role="alert">{{ error() }}</p> }
          <div class="actions">
            <button type="button" class="secondary" (click)="close()" [disabled]="busy()">取消</button>
            @if (changes().length) {
              <button type="button" class="primary" (click)="apply()" [disabled]="busy() || !picked().size">
                {{ busy() ? '調整中… ' + done() + ' / ' + picked().size : '確認調整 ' + picked().size + ' 項' }}
              </button>
            }
          </div>
        } @else {
          @let res = results()!;
          <p class="summary" role="status">已調整 {{ res.ok }} 項庫存@if (res.failed.length) {，{{ res.failed.length }} 項未完成}。</p>
          @if (res.failed.length) {
            <ul class="failed">@for (f of res.failed; track f.code) { <li>{{ f.name }}（{{ f.code }}）：{{ f.message }}</li> }</ul>
            <p class="hint">未完成的項目沒有變更，可重新匯出盤點表確認後再匯入。</p>
          }
          <div class="actions"><button type="button" class="primary" (click)="close()">完成</button></div>
        }
      }
    </dialog>
  `,
  styles: [`
    :host { display: contents; }
    .stocktake-dialog { box-sizing: border-box; width: min(980px, calc(100vw - 32px)); max-height: calc(100vh - 48px); padding: 24px; border: 0; border-radius: 14px; }
    .stocktake-dialog::backdrop { background: rgba(28, 36, 30, .45); }
    h2 { margin: 0 0 10px; font-size: 18px; }
    .summary { margin: 0 0 14px; line-height: 1.7; }
    .reason { display: grid; gap: 6px; max-width: 420px; margin-bottom: 14px; font-size: 13px; }
    .table-wrap { max-height: 52vh; overflow: auto; border: 1px solid #e2e6dc; border-radius: 10px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { padding: 9px 10px; border-bottom: 1px solid #eef1ea; text-align: left; vertical-align: top; }
    th { position: sticky; top: 0; background: #f4f6f1; font-weight: 600; white-space: nowrap; }
    td small { display: block; color: #6f7a6b; }
    .num { text-align: right; white-space: nowrap; }
    .code { font-family: ui-monospace, Consolas, monospace; font-size: 12px; white-space: nowrap; }
    .delta { font-weight: 600; color: #2f6b43; }
    .delta.down { color: #9e2f26; }
    tr.warn { background: #fff8e8; }
    .flag { display: block; margin-bottom: 2px; color: #8a5a00; }
    .note { min-width: 160px; color: #4a5547; }
    .ok { color: #2f6b43; }
    .skipped { margin-top: 14px; font-size: 13px; }
    .skipped ul, .failed { margin: 8px 0 0; padding-left: 20px; line-height: 1.7; }
    .error, .failed { color: #9e2f26; }
    .hint { color: #6f7a6b; font-size: 13px; }
    .actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 18px; }
  `],
})
export class StocktakeImport {
  private readonly api = inject(SkuAdminApi);
  private readonly box = viewChild.required<ElementRef<HTMLDialogElement>>('box');
  /** Stock was changed: the list should reload. */
  readonly changed = output<void>();
  readonly busy = signal(false);
  readonly error = signal('');
  readonly plan = signal<StocktakePlan | null>(null);
  readonly picked = signal(new Set<string>());
  readonly done = signal(0);
  readonly results = signal<{ ok: number; failed: { code: string; name: string; message: string }[] } | null>(null);
  readonly changes = computed(() => (this.plan()?.rows ?? []).filter((r) => r.delta !== 0));
  reason = '';

  async pick(event: Event) {
    const input = event.target as HTMLInputElement, file = input.files?.[0];
    input.value = '';
    if (!file || this.busy()) return;
    this.busy.set(true);
    try {
      if (file.size > 5 * 1024 * 1024) throw Error('檔案太大，請確認選的是盤點表。');
      const lines = readCounts(parseCsv(decodeCsv(await file.arrayBuffer())));
      if (!lines.length) throw Error('盤點表裡沒有填寫任何「實際盤點數量」。');
      const plan = planStocktake(lines, await this.allProducts());
      this.plan.set(plan);
      this.picked.set(new Set(plan.rows.filter((r) => r.delta !== 0 && !r.movedSinceExport).map((r) => r.skuId)));
      this.results.set(null);
      this.error.set('');
      this.done.set(0);
      this.reason = '庫存盤點 ' + taipeiDate();
      this.box().nativeElement.showModal();
    } catch (e) {
      this.plan.set({ rows: [], skipped: [] });
      this.results.set(null);
      this.error.set(e instanceof Error && e.message ? e.message : '盤點表讀取失敗。');
      this.box().nativeElement.showModal();
    } finally { this.busy.set(false); }
  }

  toggle(skuId: string) {
    const next = new Set(this.picked());
    if (!next.delete(skuId)) next.add(skuId);
    this.picked.set(next);
  }

  async apply() {
    const reason = this.reason.trim();
    if (!reason) { this.error.set('請填寫調整原因。'); return; }
    const rows = this.changes().filter((r) => this.picked().has(r.skuId));
    if (!rows.length || this.busy()) return;
    this.busy.set(true); this.error.set(''); this.done.set(0);
    let ok = 0;
    const failed: { code: string; name: string; message: string }[] = [];
    for (const r of rows) {
      try {
        await firstValueFrom(this.api.adjustStock(r.skuId, r.stockVersion, r.delta, adjustmentReason(reason, r.note)));
        ok++;
      } catch (e) {
        failed.push({ code: r.code, name: `${r.name} ${r.label}`, message: failure(e) });
      }
      this.done.update((n) => n + 1);
    }
    this.busy.set(false);
    this.results.set({ ok, failed });
    if (ok) this.changed.emit();
  }

  close() {
    if (this.busy()) return;
    this.box().nativeElement.close();
    this.plan.set(null);
    this.results.set(null);
  }

  /** Every general (public) product option, across all divisions, with its current stock and version. */
  private async allProducts(): Promise<AdminFamily[]> {
    const all: AdminFamily[] = [];
    for (let page = 1; page <= 500; page++) {
      const r = await firstValueFrom(this.api.families({ productKind: 'fixed_physical', channel: 'public', page, limit: PAGE }));
      all.push(...r.items);
      if (r.items.length < PAGE || all.length >= Number(r.total)) break;
    }
    return all;
  }
}

function taipeiDate(at = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}
function failure(e: unknown): string {
  const err = e as { status?: number; error?: { code?: string; message?: string } };
  if (err?.status === 409) return '庫存在這段時間內有變動，未調整';
  if (err?.status === 401 || err?.status === 403) return '登入逾時或沒有權限';
  return err?.error?.message || '調整失敗';
}


import { Component, ElementRef, inject, output, signal, viewChild } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { firstValueFrom } from 'rxjs';
import { AdminFamily, SkuAdminApi } from '../../services/sku-admin';
import { decodeCsv, parseCsv } from './stocktake';
import { PricePlan, money, planPrices, readPrices } from './price-sheet';

const PAGE = 40; // the largest page the admin list API serves

/**
 * 匯入價格表: pick the 價格表 with 新一般售價 / 新會員價 filled in, check the changes, then update the ticked options.
 * Every change goes through the normal option edit (version check + audit record), one option at a time.
 */
@Component({
  selector: 'app-price-import',
  imports: [DecimalPipe],
  template: `
    <button type="button" class="action-info price-open" (click)="file.click()" [disabled]="busy()"
      title="選擇填好「新一般售價」或「新會員價」的價格表（CSV），確認差異後批次修改價格">{{ busy() && !plan() ? '讀取中…' : '匯入價格表' }}</button>
    <input #file type="file" accept=".csv,text/csv" hidden (change)="pick($event)" />

    <dialog #box class="price-dialog" (cancel)="$event.preventDefault(); close()">
      <h2>匯入價格表</h2>
      @if (plan(); as p) {
        @if (!results()) {
          <p class="summary">
            共讀到 {{ p.rows.length + p.unchanged + p.skipped.length }} 列有填新價格：需要修改 {{ p.rows.length }} 項、與目前價格相同 {{ p.unchanged }} 項@if (p.skipped.length) {、無法處理 {{ p.skipped.length }} 列}。
          </p>
          @if (p.rows.length) {
            <div class="table-wrap">
              <table>
                <thead><tr><th>修改</th><th>商品 / 規格</th><th>商品編號</th><th class="num">一般售價</th><th class="num">會員價</th><th>說明</th></tr></thead>
                <tbody>
                  @for (r of p.rows; track r.skuId) {
                    <tr [class.warn]="r.movedSinceExport">
                      <td><input type="checkbox" [checked]="picked().has(r.skuId)" (change)="toggle(r.skuId)" [attr.aria-label]="'修改 ' + r.name + ' ' + r.label" [disabled]="busy()" /></td>
                      <td>{{ r.name }}<small>{{ r.label }}</small></td>
                      <td class="code">{{ r.code }}</td>
                      <td class="num">@if (r.regular !== r.currentRegular) {<s>{{ r.currentRegular | number }}</s> → <b>{{ r.regular | number }}</b>} @else { {{ r.regular | number }} }</td>
                      <td class="num">@if (r.member !== r.currentMember) {<s>{{ r.currentMember === null ? '無' : (r.currentMember | number) }}</s> → <b>{{ r.member === null ? '無' : (r.member | number) }}</b>} @else { {{ r.member === null ? '無' : (r.member | number) }} }</td>
                      <td class="note">@if (r.movedSinceExport) {<span class="flag">匯出後價格已被修改過，表上的「目前價格」與系統不同，請確認後再勾選</span>}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
            <p class="hint">會員價降價時，收藏這項商品的會員會收到降價通知。</p>
          } @else if (p.unchanged) {
            <p class="ok">所有填寫的價格都與目前相同，不需要修改。</p>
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
            @if (p.rows.length) {
              <button type="button" class="primary" (click)="apply()" [disabled]="busy() || !picked().size">
                {{ busy() ? '修改中… ' + done() + ' / ' + picked().size : '確認修改 ' + picked().size + ' 項' }}
              </button>
            }
          </div>
        } @else {
          @let res = results()!;
          <p class="summary" role="status">已修改 {{ res.ok }} 項價格@if (res.failed.length) {，{{ res.failed.length }} 項未完成}。</p>
          @if (res.failed.length) {
            <ul class="failed">@for (f of res.failed; track f.code) { <li>{{ f.name }}（{{ f.code }}）：{{ f.message }}</li> }</ul>
            <p class="hint">未完成的項目沒有變更，可重新匯出價格表確認後再匯入。</p>
          }
          <div class="actions"><button type="button" class="primary" (click)="close()">完成</button></div>
        }
      } @else {
        <p class="error" role="alert">{{ error() }}</p>
        <div class="actions"><button type="button" class="primary" (click)="close()">關閉</button></div>
      }
    </dialog>
  `,
  styles: [`
    :host { display: contents; }
    .price-dialog { box-sizing: border-box; width: min(980px, calc(100vw - 32px)); max-height: calc(100vh - 48px); padding: 24px; border: 0; border-radius: 14px; }
    .price-dialog::backdrop { background: rgba(28, 36, 30, .45); }
    h2 { margin: 0 0 10px; font-size: 18px; }
    .summary { margin: 0 0 14px; line-height: 1.7; }
    .table-wrap { max-height: 52vh; overflow: auto; border: 1px solid #e2e6dc; border-radius: 10px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { padding: 9px 10px; border-bottom: 1px solid #eef1ea; text-align: left; vertical-align: top; }
    th { position: sticky; top: 0; background: #f4f6f1; font-weight: 600; white-space: nowrap; }
    td small { display: block; color: #6f7a6b; }
    .num { text-align: right; white-space: nowrap; }
    .num s { color: #8a948a; }
    .num b { color: #2f4a37; }
    .code { font-family: ui-monospace, Consolas, monospace; font-size: 12px; white-space: nowrap; }
    tr.warn { background: #fff8e8; }
    .flag { display: block; color: #8a5a00; }
    .note { min-width: 160px; color: #4a5547; }
    .ok { color: #2f6b43; }
    .skipped { margin-top: 14px; font-size: 13px; }
    .skipped ul, .failed { margin: 8px 0 0; padding-left: 20px; line-height: 1.7; }
    .error, .failed { color: #9e2f26; }
    .hint { margin: 10px 0 0; color: #6f7a6b; font-size: 13px; }
    .actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 18px; }
  `],
})
export class PriceImport {
  private readonly api = inject(SkuAdminApi);
  private readonly box = viewChild.required<ElementRef<HTMLDialogElement>>('box');
  /** Prices were changed: the list should reload. */
  readonly changed = output<void>();
  readonly busy = signal(false);
  readonly error = signal('');
  readonly plan = signal<PricePlan | null>(null);
  readonly picked = signal(new Set<string>());
  readonly done = signal(0);
  readonly results = signal<{ ok: number; failed: { code: string; name: string; message: string }[] } | null>(null);
  private families = new Map<string, AdminFamily>();

  async pick(event: Event) {
    const input = event.target as HTMLInputElement, file = input.files?.[0];
    input.value = '';
    if (!file || this.busy()) return;
    this.busy.set(true);
    this.results.set(null); this.error.set(''); this.done.set(0);
    try {
      if (file.size > 5 * 1024 * 1024) throw Error('檔案太大，請確認選的是價格表。');
      const lines = readPrices(parseCsv(decodeCsv(await file.arrayBuffer())));
      if (!lines.length) throw Error('價格表裡沒有填寫任何「新一般售價」或「新會員價」。');
      const all = await this.allProducts();
      this.families = new Map(all.map((f) => [f.familyId, f]));
      const plan = planPrices(lines, all);
      this.plan.set(plan);
      this.picked.set(new Set(plan.rows.filter((r) => !r.movedSinceExport).map((r) => r.skuId)));
    } catch (e) {
      this.plan.set(null);
      this.error.set(e instanceof Error && e.message ? e.message : '價格表讀取失敗。');
    } finally {
      this.busy.set(false);
      this.box().nativeElement.showModal();
    }
  }

  toggle(skuId: string) {
    const next = new Set(this.picked());
    if (!next.delete(skuId)) next.add(skuId);
    this.picked.set(next);
  }

  async apply() {
    const rows = (this.plan()?.rows ?? []).filter((r) => this.picked().has(r.skuId));
    if (!rows.length || this.busy()) return;
    this.busy.set(true); this.error.set(''); this.done.set(0);
    let ok = 0;
    const failed: { code: string; name: string; message: string }[] = [];
    for (const r of rows) {
      const f = this.families.get(r.familyId), s = f?.skus.find((x) => x.skuId === r.skuId);
      try {
        if (!f || !s) throw Error('找不到這項規格');
        // The same body the product editor sends; only the two prices change. Each save bumps the product's
        // version, so the next option of the same product uses the product this save returned.
        const next = await firstValueFrom(this.api.patchSku(f.familyId, s.skuId, {
          code: s.code, label: s.label, options: s.options, status: s.status as 'active' | 'inactive', imageAssetId: s.imageAssetId,
          regularPrice: money(r.regular), memberPrice: r.member === null ? null : money(r.member),
          expectedSkuVersion: s.skuVersion, expectedFamilyVersion: f.version,
        }));
        this.families.set(next.familyId, next);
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
    this.error.set('');
  }

  /** Every general (public) product option, across all divisions, with its current prices and versions. */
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

function failure(e: unknown): string {
  const err = e as { status?: number; error?: { code?: string; message?: string }; message?: string };
  if (err?.status === 409 && err.error?.code === 'SKU_VERSION_CONFLICT') return '這項商品在這段時間內被修改過，未變更';
  if (err?.status === 401 || err?.status === 403) return '登入逾時或沒有權限';
  return err?.error?.message || err?.message || '修改失敗';
}

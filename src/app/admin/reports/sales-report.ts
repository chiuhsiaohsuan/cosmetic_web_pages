import { Component, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { environment } from '../../../enviroments/enviroment';
import { taipeiDate } from '../orders/admin-cod-report';
import { downloadText } from '../products/inventory-export';
import { salesCsv, salesCsvName } from './sales-report-csv';

export interface SalesPoint { period: string; revenue: number; orders: number; }
export interface SalesReportData {
  from: string; to: string; unit: 'day' | 'month';
  totals: { revenue: number; orders: number; average: number; refunds: number; refundCount: number; net: number };
  series: SalesPoint[];
  methods: { method: string; revenue: number; orders: number }[];
  top: { familyId: string | null; name: string; quantity: number; revenue: number }[];
  /** 會員分析 (missing from an older server). */
  customers?: CustomerAnalysis;
  /** 療程分析 (null before 080; missing from an older server). */
  treatments?: TreatmentAnalysis | null;
  /** 儲值金 (null before 091; missing from an older server). */
  storedValue?: StoredValueAnalysis | null;
}
export interface StoredValueAnalysis {
  topups: { count: number; principal: number; bonus: number; online: number; shop: number };
  used: { count: number; principal: number; bonus: number };
  withdrawn: { count: number; principal: number; bonus: number };
  held: { members: number; principal: number; bonus: number };
}
export interface MemberGroup { key: string; label: string; members: number; orders: number; revenue: number; average: number; }
export interface TreatmentAnalysis {
  singles: number; packages: number; revenue: number; sessionsDone: number;
  outstanding: { orders: number; paidSessions: number; bonusSessions: number; value: number };
  trial: { members: number; converted: number; rate: number } | null;
  byTreatment: { id: string; name: string; singles: number; packages: number; revenue: number; sessionsDone: number; openSessions: number; openValue: number }[];
}
export interface CustomerGroup { members: number; orders: number; revenue: number; }
export interface CustomerAnalysis {
  members: number; guestOrders: number; guestRevenue: number; newCustomers: CustomerGroup; returning: CustomerGroup; repeatRate: number;
  bands: { label: string; orders: number; revenue: number }[]; coupons: { orders: number; revenue: number; discount: number };
  /** 會員等級 (their tier now) and 得知管道 (086); null before their schema, missing from an older server. */
  byTier?: MemberGroup[] | null; bySource?: MemberGroup[] | null;
}

/** A round axis top and its 4 steps for the largest value (0 → 1000 so an empty chart still has an axis). */
export function niceScale(max: number): number[] {
  if (!(max > 0)) return [0, 250, 500, 750, 1000];
  const raw = max / 4, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  return [0, 1, 2, 3, 4].map((i) => i * step);
}
const shift = (d: string, days: number) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + days); return t.toISOString().slice(0, 10); };

/** Chart geometry (SVG units). */
const W = 720, H = 240, L = 64, R = 12, T = 12, B = 28;

/**
 * 後台 › 銷售報表: paid, not cancelled orders in a Taipei date range (counted on the day they were paid; 點數兌換 is
 * not a sale). Totals, each day's (or month's) 營業額 as columns with a hover readout and a table view, how orders
 * were paid, and the ten best-selling products.
 */
@Component({
  selector: 'app-sales-report',
  imports: [FormsModule, DecimalPipe, RouterLink],
  templateUrl: './sales-report.html',
  styleUrl: './sales-report.css',
})
export class SalesReport {
  private http = inject(HttpClient);
  readonly W = W; readonly H = H; readonly L = L; readonly T = T; readonly B = B;
  readonly presets = [
    { id: '7', label: '近 7 天' }, { id: '30', label: '近 30 天' }, { id: 'month', label: '本月' },
    { id: 'last', label: '上月' }, { id: '12m', label: '近 12 個月' },
  ];
  preset = signal('30');
  from = shift(taipeiDate(), -29);
  to = taipeiDate();
  data = signal<SalesReportData | null>(null);
  loading = signal(false);
  error = signal('');
  hover = signal<number | null>(null);

  constructor() { this.load(); }

  pick(id: string) {
    const today = taipeiDate();
    const first = today.slice(0, 8) + '01';
    if (id === '7') { this.from = shift(today, -6); this.to = today; }
    else if (id === '30') { this.from = shift(today, -29); this.to = today; }
    else if (id === 'month') { this.from = first; this.to = today; }
    else if (id === 'last') { this.to = shift(first, -1); this.from = this.to.slice(0, 8) + '01'; }
    else { const d = new Date(first + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() - 11); this.from = d.toISOString().slice(0, 10); this.to = today; }
    this.preset.set(id);
    this.load();
  }
  custom() { this.preset.set(''); this.load(); }
  /** Everything on the page for the chosen period, as a CSV file for Excel. */
  download() { const d = this.data(); if (d) downloadText(salesCsv(d), salesCsvName(d)); }

  load() {
    if (!this.from || !this.to) return this.error.set('請選擇開始與結束日期');
    this.loading.set(true); this.error.set(''); this.hover.set(null);
    this.http.get<SalesReportData>(`${environment.apiUrl}/admin/orders/sales-report`, { params: { from: this.from, to: this.to } }).subscribe({
      next: (r) => { this.data.set(r); this.loading.set(false); },
      error: (e) => { this.loading.set(false); this.error.set(e?.error?.message || '報表暫時無法載入，請稍後再試'); },
    });
  }

  ticks = computed(() => niceScale(Math.max(0, ...(this.data()?.series || []).map((p) => p.revenue))));
  /** One column per day / month: x, width and height in SVG units, and where its label goes. */
  columns = computed(() => {
    const s = this.data()?.series || [];
    const top = this.ticks()[4];
    const band = (W - L - R) / Math.max(1, s.length);
    const width = Math.min(24, Math.max(2, band * 0.6));
    const every = Math.max(1, Math.ceil(s.length / 8));
    return s.map((p, i) => {
      const h = top ? ((H - T - B) * p.revenue) / top : 0;
      return { ...p, i, bandX: L + band * i, band, x: L + band * i + (band - width) / 2, width, h, y: H - B - h,
        label: i % every === 0 ? this.short(p.period) : '' };
    });
  });
  y(v: number) { const top = this.ticks()[4]; return H - B - (top ? ((H - T - B) * v) / top : 0); }
  /** A column with a 4px rounded top and a square foot on the baseline. */
  path(c: { x: number; width: number; h: number; y: number }) {
    if (c.h <= 0) return '';
    const r = Math.min(4, c.width / 2, c.h);
    return `M${c.x},${H - B}V${c.y + r}Q${c.x},${c.y} ${c.x + r},${c.y}H${c.x + c.width - r}Q${c.x + c.width},${c.y} ${c.x + c.width},${c.y + r}V${H - B}Z`;
  }
  short(period: string) { return period.length === 7 ? `${Number(period.slice(5))}月` : `${Number(period.slice(5, 7))}/${Number(period.slice(8))}`; }
  long(period: string) { return period.length === 7 ? period.replace('-', ' 年 ') + ' 月' : period.replaceAll('-', '/'); }
  money(v: number) { return v >= 10000 ? `${Math.round(v / 1000) / 10} 萬` : v.toLocaleString('zh-TW'); }
  hovered = computed(() => { const i = this.hover(); return i == null ? null : this.columns()[i] ?? null; });
  /** Readout position as a share of the chart width, kept inside the chart. */
  tipLeft = computed(() => { const c = this.hovered(); return c ? Math.min(85, Math.max(15, ((c.bandX + c.band / 2) / W) * 100)) : 0; });
  methodMax = computed(() => Math.max(1, ...(this.data()?.methods || []).map((m) => m.revenue)));
  bandMax = computed(() => Math.max(1, ...(this.data()?.customers?.bands || []).map((b) => b.orders)));
  share(v: number) { const t = this.data()?.totals.revenue || 0; return t ? Math.round((v / t) * 1000) / 10 : 0; }
  key(e: KeyboardEvent) {
    const n = this.columns().length, i = this.hover();
    if (!n) return;
    if (e.key === 'ArrowRight') { this.hover.set(i == null ? 0 : Math.min(n - 1, i + 1)); e.preventDefault(); }
    else if (e.key === 'ArrowLeft') { this.hover.set(i == null ? n - 1 : Math.max(0, i - 1)); e.preventDefault(); }
    else if (e.key === 'Escape') this.hover.set(null);
  }
}

import { Component, DestroyRef, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { timeout } from 'rxjs';
import { PointsService } from '../../services/points';
import {
  PointsMallRefundCasesApi,
  RefundCaseClassification,
  RefundCaseEntry,
  RefundCaseLookup,
  RefundCaseResolution,
  RefundCasesCapabilities,
  RefundReconciliationCase,
} from '../../services/points-mall-refund-cases';

import { OrderNoPipe } from '../../shared/order-no';
type Review = { refundId: string; entry: RefundCaseEntry };
type Pending = { refundId: string; key: string };
const MAX_POINTS = 2147483647;

function positiveInt(value: string): number | null {
  if (!/^[1-9]\d{0,9}$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed <= MAX_POINTS ? parsed : null;
}

@Component({
  selector: 'app-points-mall-refund-cases',
  imports: [OrderNoPipe, DatePipe, FormsModule, RouterLink],
  templateUrl: './refund-cases.html',
  styleUrl: './refund-cases.css',
})
export class PointsMallRefundCases {
  readonly api = inject(PointsMallRefundCasesApi);
  private points = inject(PointsService);
  private destroy = inject(DestroyRef);
  private generation = 0;
  private pending: Pending | null = null;

  capabilities = signal<RefundCasesCapabilities | null>(null);
  items = signal<RefundReconciliationCase[]>([]);
  selectedId = signal('');
  classification = signal<RefundCaseClassification>('redeemed');
  holdOrderId = signal('');
  pointsAmount = signal('');
  reason = signal('');
  review = signal<Review | null>(null);
  lookupKey = signal('');
  lookupBusy = signal(false);
  lookupResult = signal<RefundCaseLookup | null>(null);
  loading = signal(false);
  submitting = signal(false);
  unknown = signal(false);
  identityChanged = signal(false);
  error = signal('');
  message = signal('');

  constructor() {
    this.points.watchIdentity(() => {
      this.generation++;
      this.items.set([]);
      this.capabilities.set(null);
      this.selectedId.set('');
      this.review.set(null);
      this.pending = null;
      this.lookupKey.set('');
      this.lookupResult.set(null);
      this.lookupBusy.set(false);
      this.loading.set(false);
      this.submitting.set(false);
      this.unknown.set(false);
      this.identityChanged.set(true);
      this.error.set('登入身分已變更，請重新進入管理頁。');
      this.message.set('');
    }, this.destroy);
  }

  ngOnInit() {
    this.api.capabilities().pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: value => {
        if (this.identityChanged()) return;
        this.capabilities.set(value);
        if (!value.readEnabled) this.error.set('退款案件查詢尚未開放。');
        else this.load();
      },
      error: () => this.error.set('暫時無法確認退款案件功能狀態。'),
    });
  }

  canWrite() {
    const value = this.capabilities();
    return this.api.enabled && value?.readEnabled === true &&
      value.lookupEnabled === true && value.resolutionEnabled === true &&
      !this.identityChanged();
  }

  selectedCase() {
    return this.items().find(item => item.refundId === this.selectedId()) ?? null;
  }

  load() {
    if (!this.capabilities()?.readEnabled || this.loading() || this.unknown() ||
        this.identityChanged()) return;
    const generation = ++this.generation;
    this.loading.set(true);
    this.error.set('');
    this.api.listOpen().pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: value => {
        if (generation !== this.generation) return;
        this.items.set(value.items);
        this.loading.set(false);
        if (this.selectedId() && !value.items.some(item => item.refundId === this.selectedId()))
          this.selectedId.set('');
      },
      error: () => {
        if (generation !== this.generation) return;
        this.loading.set(false);
        this.error.set('無法載入未解案件；沒有變更帳務資料。');
      },
    });
  }

  select(item: RefundReconciliationCase) {
    if (this.submitting() || this.unknown()) return;
    this.selectedId.set(item.refundId);
    this.classification.set('redeemed');
    this.holdOrderId.set('');
    this.pointsAmount.set(String(item.remainingPoints));
    this.reason.set('');
    this.review.set(null);
    this.error.set('');
    this.message.set('');
  }

  changeClassification(value: string) {
    if (this.submitting() || this.unknown()) return;
    if (value !== 'redeemed' && value !== 'reserved') return;
    this.classification.set(value);
    if (value === 'redeemed') this.holdOrderId.set('');
    this.review.set(null);
  }

  changeEntry() {
    if (this.submitting() || this.unknown()) return;
    this.review.set(null);
  }

  reviewEntry() {
    if (this.submitting() || this.unknown() || !this.canWrite()) return;
    this.error.set('');
    const current = this.selectedCase();
    const points = positiveInt(this.pointsAmount());
    const holdOrderId = this.classification() === 'reserved' ? this.holdOrderId().trim() : null;
    const reason = this.reason().trim();
    if (!current || !points || points > current.remainingPoints ||
        this.classification() === 'reserved' && !/^[1-9]\d{0,9}$/.test(holdOrderId ?? '') ||
        this.classification() === 'reserved' && Number(holdOrderId) > MAX_POINTS ||
        !reason || reason.length > 500 || /[\u0000-\u001f\u007f]/.test(reason)) {
      this.error.set('請核對分類、預留訂單編號、歸屬點數及原因；歸屬點數不得超過案件剩餘額。');
      this.review.set(null);
      return;
    }
    this.review.set({
      refundId: current.refundId,
      entry: { classification: this.classification(), holdOrderId, points, reason },
    });
  }

  submit() {
    const review = this.review();
    if (!review || !this.canWrite() || this.submitting() || this.unknown() ||
        this.loading() || this.lookupBusy()) return;
    const current = this.selectedCase();
    if (!current || current.refundId !== review.refundId ||
        review.entry.points > current.remainingPoints) return;
    let key: string;
    try {
      key = globalThis.crypto.randomUUID();
    } catch {
      this.error.set('無法建立安全的原請求鍵，未送出分類。');
      return;
    }
    this.pending = { refundId: review.refundId, key };
    this.lookupKey.set(key);
    this.lookupResult.set(null);
    this.submitting.set(true);
    this.error.set('');
    this.message.set('');
    this.api.resolve(review.refundId, review.entry, key)
      .pipe(timeout(15000), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: result => {
          this.submitting.set(false);
          if (this.identityChanged()) return;
          if (!this.matchesPending(result)) {
            this.unknown.set(true);
            this.error.set('伺服器回覆與原案件不符，請只查詢原請求結果。');
            return;
          }
          this.pending = null;
          this.unknown.set(false);
          this.review.set(null);
          if (result.status === 'resolved') this.selectedId.set('');
          else this.pointsAmount.set(String(result.remainingPoints));
          this.reason.set('');
          this.holdOrderId.set('');
          this.message.set(result.status === 'resolved'
            ? '案件歸屬已記錄；會員欠點未變更。'
            : '本次歸屬已記錄；案件仍有未分類點數，會員欠點未變更。');
          this.load();
        },
        error: error => {
          this.submitting.set(false);
          if (this.identityChanged()) return;
          this.unknown.set(error?.status === 0 || error?.status >= 500 ||
            error?.error?.outcome === 'unknown');
          if (this.unknown())
            this.error.set('分類結果不明；請保留原請求鍵並查詢結果，不要重新提交。');
          else {
            this.pending = null;
            this.review.set(null);
            this.error.set('分類未完成，請重新載入案件並核對後再操作。');
          }
        },
      });
  }

  lookup() {
    if (!this.capabilities()?.lookupEnabled || this.identityChanged() ||
        !/^[A-Za-z0-9-]{16,100}$/.test(this.lookupKey()) ||
        this.lookupBusy() || this.submitting()) return;
    this.lookupBusy.set(true);
    this.error.set('');
    this.api.lookup(this.lookupKey()).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: result => {
        this.lookupBusy.set(false);
        if (this.identityChanged()) return;
        this.lookupResult.set(result);
        if (result.status !== 'committed') return;
        if (this.pending && !this.matchesPending(result.result)) {
          this.error.set('查詢結果與原案件不符；請保留原請求鍵並停止操作。');
          return;
        }
        if (this.pending) {
          this.pending = null;
          this.unknown.set(false);
          this.review.set(null);
          if (result.result.status === 'resolved') this.selectedId.set('');
          else this.pointsAmount.set(String(result.result.remainingPoints));
          this.reason.set('');
          this.holdOrderId.set('');
        }
        this.message.set('原請求已確認完成；未重送交易，請重新載入案件。');
        this.load();
      },
      error: () => {
        this.lookupBusy.set(false);
        this.error.set('無法確認原請求結果；請保留原請求鍵，不要重新提交。');
      },
    });
  }

  private matchesPending(result: RefundCaseResolution) {
    return !!this.pending && result.refundId === this.pending.refundId &&
      result.balanceChanged === false;
  }
}

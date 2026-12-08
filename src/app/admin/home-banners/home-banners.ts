import { fadingNotice } from '../admin-notice';
import {
  Component,
  DestroyRef,
  ElementRef,
  ViewChild,
  inject,
  signal,
  OnInit,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HomeBanner, HomeBannerService } from '../../services/home-banners';
import { AdminState, adminReadError } from '../admin-state';
@Component({
  selector: 'app-admin-home-banners',
  imports: [FormsModule, AdminState],
  templateUrl: './home-banners.html',
  styleUrl: './home-banners.css',
})
export class AdminHomeBanners implements OnInit {
  api = inject(HomeBannerService);
  private destroy = inject(DestroyRef);
  private host: ElementRef<HTMLElement> = inject(ElementRef);
  rows = signal<HomeBanner[]>([]);
  loading = signal(false);
  saving = signal(false);
  error = signal('');
  message = fadingNotice();
  editor = signal(false);
  deleting = signal<HomeBanner | null>(null);
  formError = signal('');
  uncertain = signal(false);
  preview = signal('');
  imageLoading = signal(false);
  sorting = signal(false);
  sortError = signal('');
  needsReload = signal(false);
  dragging = signal<string | null>(null);
  dropTarget = signal<string | null>(null);
  private pointer: {
    id: string;
    pointerId: number;
    handle: HTMLElement;
    x: number;
    y: number;
    moved: boolean;
  } | null = null;
  private scrollFrame = 0;
  private pointerY = 0;
  private pointerX = 0;
  original: HomeBanner | null = null;
  image: File | null = null;
  draft = { alt: '', sortOrder: 0, active: false };
  private reader: FileReader | null = null;
  constructor() {
    this.destroy.onDestroy(() => {
      this.clearPreview();
      this.cancelDrag();
    });
  }
  @ViewChild('dialog') set dialog(ref: ElementRef<HTMLDialogElement> | undefined) {
    if (ref)
      queueMicrotask(() => {
        if (ref.nativeElement.isConnected && !ref.nativeElement.open) ref.nativeElement.showModal();
      });
  }
  ngOnInit() {
    this.load();
  }
  load() {
    if (this.sorting() || this.saving()) return;
    this.cancelDrag();
    this.loading.set(true);
    this.error.set('');
    this.api
      .list()
      .pipe(
        takeUntilDestroyed(this.destroy),
        finalize(() => this.loading.set(false)),
      )
      .subscribe({
        next: (data) => {
          this.rows.set(data.items);
          this.needsReload.set(false);
          this.sortError.set('');
        },
        error: (e) =>
          this.error.set(
            e.error?.code === 'BANNER_SCHEMA_NOT_READY'
              ? e.error.message
              : adminReadError(e, '輪播圖片'),
          ),
      });
  }
  open(row?: HomeBanner) {
    if (this.saving() || this.sorting() || this.needsReload()) return;
    this.clearPreview();
    this.original = row || null;
    this.image = null;
    this.formError.set('');
    this.uncertain.set(false);
    this.draft = row
      ? { alt: row.alt, sortOrder: row.sortOrder, active: row.active }
      : {
          alt: '',
          sortOrder: Math.min(
            2147483647,
            Math.max(0, ...this.rows().map((row) => row.sortOrder)) + 10,
          ),
          active: false,
        };
    this.preview.set(row ? this.api.imageUrl(row.image) : '');
    this.editor.set(true);
  }
  selectImage(event: Event) {
    if (this.saving() || this.uncertain()) return;
    const input = event.target as HTMLInputElement,
      file = input.files?.[0];
    this.formError.set('');
    if (!file) return;
    if (
      !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
      file.size === 0 || file.size > 40 * 1024 * 1024 /* larger photos are scaled down before upload (shared/image-upload.ts) */
    ) {
      this.formError.set('請選擇 40 MB 以內的 PNG、JPEG 或 WebP 圖片（過大的圖片會自動縮小）');
      input.value = '';
      return;
    }
    this.clearPreview();
    this.image = file;
    this.imageLoading.set(true);
    const reader = new FileReader();
    this.reader = reader;
    reader.onload = () => {
      if (this.reader === reader) {
        this.preview.set(String(reader.result));
        this.imageLoading.set(false);
      }
    };
    reader.onerror = () => {
      if (this.reader === reader) {
        this.image = null;
        this.imageLoading.set(false);
        this.preview.set(this.original ? this.api.imageUrl(this.original.image) : '');
        this.formError.set('圖片讀取失敗，請重新選擇');
      }
    };
    reader.readAsDataURL(file);
  }
  private clearPreview() {
    if (this.reader?.readyState === FileReader.LOADING) this.reader.abort();
    this.reader = null;
    this.imageLoading.set(false);
  }
  close(event?: Event) {
    if (this.saving()) {
      event?.preventDefault();
      return;
    }
    this.editor.set(false);
    this.deleting.set(null);
    this.clearPreview();
    this.image = null;
  }
  private failure(e: any) {
    this.uncertain.set(e.error?.code === 'COMMIT_UNKNOWN' || e.status === 0);
    if (this.uncertain()) {
      this.needsReload.set(true);
      this.sortError.set('上次操作結果不明，請重新讀取列表確認後再繼續；不會自動重送。');
    }
    this.formError.set(
      this.uncertain()
        ? '儲存結果不明，請關閉並重新讀取列表確認，不要重複提交。'
        : e.error?.message || '操作失敗，請重試',
    );
  }
  save() {
    if (this.saving() || this.uncertain() || this.needsReload() || this.imageLoading()) return;
    if (!this.draft.alt.trim() || (!this.original && !this.image)) {
      this.formError.set('請填寫圖片說明並選擇輪播圖片');
      return;
    }
    this.saving.set(true);
    this.formError.set('');
    this.api
      .save(this.draft, this.original, this.image)
      .pipe(
        takeUntilDestroyed(this.destroy),
        finalize(() => this.saving.set(false)),
      )
      .subscribe({
        next: () => {
          this.editor.set(false);
          this.clearPreview();
          this.message.set('輪播已儲存');
          this.saving.set(false);
          this.load();
        },
        error: (e) => this.failure(e),
      });
  }
  requestDelete(row: HomeBanner) {
    if (this.saving() || this.sorting() || this.needsReload()) return;
    this.formError.set('');
    this.uncertain.set(false);
    this.deleting.set(row);
  }
  remove() {
    const row = this.deleting();
    if (!row || this.saving() || this.uncertain()) return;
    this.saving.set(true);
    this.api
      .remove(row)
      .pipe(
        takeUntilDestroyed(this.destroy),
        finalize(() => this.saving.set(false)),
      )
      .subscribe({
        next: () => {
          this.deleting.set(null);
          this.message.set('輪播已刪除');
          this.saving.set(false);
          this.load();
        },
        error: (e) => this.failure(e),
      });
  }
  private canSort() {
    return (
      !this.loading() &&
      !this.saving() &&
      !this.sorting() &&
      !this.needsReload() &&
      !this.editor() &&
      !this.deleting()
    );
  }
  startDrag(event: PointerEvent, row: HomeBanner) {
    if (!this.canSort() || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget as HTMLElement;
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);
    this.pointer = {
      id: row.id,
      pointerId: event.pointerId,
      handle,
      x: event.clientX,
      y: event.clientY,
      moved: false,
    };
  }
  moveDrag(event: PointerEvent) {
    const pointer = this.pointer;
    if (!pointer || pointer.pointerId !== event.pointerId) return;
    this.pointerX = event.clientX;
    this.pointerY = event.clientY;
    if (!pointer.moved && Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) < 6)
      return;
    event.preventDefault();
    pointer.moved = true;
    this.dragging.set(pointer.id);
    this.updateTarget();
    if (!this.scrollFrame) this.autoScroll();
  }
  private updateTarget() {
    const row = this.host.nativeElement.ownerDocument
      .elementFromPoint(this.pointerX, this.pointerY)
      ?.closest('tr[data-banner-id]');
    this.dropTarget.set(
      row && this.host.nativeElement.contains(row) ? row.getAttribute('data-banner-id') : null,
    );
  }
  private autoScroll() {
    if (!this.pointer?.moved) return;
    const view = this.host.nativeElement.ownerDocument.defaultView!;
    const speed = this.pointerY < 80 ? -12 : this.pointerY > view.innerHeight - 80 ? 12 : 0;
    if (speed) {
      view.scrollBy(0, speed);
      this.updateTarget();
    }
    this.scrollFrame = requestAnimationFrame(() => {
      this.scrollFrame = 0;
      this.autoScroll();
    });
  }
  endDrag(event: PointerEvent) {
    const pointer = this.pointer;
    if (!pointer || pointer.pointerId !== event.pointerId) return;
    const target = this.dropTarget(),
      moved = pointer.moved;
    this.cancelDrag();
    if (moved && target)
      this.moveRow(
        pointer.id,
        this.rows().findIndex((row) => row.id === target),
      );
  }
  cancelDrag() {
    const pointer = this.pointer;
    this.pointer = null;
    if (pointer?.handle.hasPointerCapture(pointer.pointerId))
      pointer.handle.releasePointerCapture(pointer.pointerId);
    if (this.scrollFrame) cancelAnimationFrame(this.scrollFrame);
    this.scrollFrame = 0;
    this.dragging.set(null);
    this.dropTarget.set(null);
  }
  sortKey(event: KeyboardEvent, row: HomeBanner) {
    if (event.key === 'Escape') {
      this.cancelDrag();
      return;
    }
    if (this.pointer) return;
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) || !this.canSort()) return;
    event.preventDefault();
    const index = this.rows().findIndex((item) => item.id === row.id);
    const target =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? this.rows().length - 1
          : index + (event.key === 'ArrowUp' ? -1 : 1);
    this.moveRow(row.id, target, true);
  }
  private moveRow(id: string, target: number, focus = false) {
    if (!this.canSort() || target < 0 || target >= this.rows().length) return;
    const before = this.rows(),
      from = before.findIndex((row) => row.id === id);
    if (from < 0 || from === target) return;
    const ordered = [...before];
    ordered.splice(target, 0, ordered.splice(from, 1)[0]);
    this.rows.set(ordered);
    this.sorting.set(true);
    this.message.set('正在儲存順序…');
    this.sortError.set('');
    this.api
      .reorder(ordered)
      .pipe(
        takeUntilDestroyed(this.destroy),
        finalize(() => this.sorting.set(false)),
      )
      .subscribe({
        next: (data) => {
          this.rows.set(
            data.items.map((item) => ({ ...ordered.find((row) => row.id === item.id)!, ...item })),
          );
          this.message.set('輪播順序已儲存');
          if (focus)
            setTimeout(() =>
              this.host.nativeElement
                .querySelector<HTMLButtonElement>(`[data-banner-id="${id}"] .drag-handle`)
                ?.focus({ preventScroll: true }),
            );
        },
        error: (e) => {
          this.rows.set(before);
          this.needsReload.set(true);
          this.message.set('');
          this.sortError.set(
            e.error?.code === 'COMMIT_UNKNOWN' || e.status === 0
              ? '排序結果不明，請重新讀取確認；不會自動重送。'
              : e.error?.message || '排序儲存失敗，請重新讀取後再試。',
          );
        },
      });
  }
}

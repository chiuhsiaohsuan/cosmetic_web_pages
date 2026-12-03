import { Directive, HostBinding, HostListener, input, signal } from '@angular/core';

/** State shared by the items of one sortable list: which item is being dragged and where it would land. */
export class SortGroup {
  readonly from = signal<number | null>(null);
  readonly over = signal<number | null>(null);
  constructor(private readonly onMove: (from: number, to: number) => void) {}
  drop(to: number) {
    const from = this.from();
    this.reset();
    if (from !== null && from !== to) this.onMove(from, to);
  }
  reset() { this.from.set(null); this.over.set(null); }
}

/** Moves one entry of an array to a new index (returns a new array). */
export function moveItem<T>(rows: readonly T[], from: number, to: number): T[] {
  const next = [...rows];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/**
 * Drag-and-drop reordering with the browser's native drag events (mouse/trackpad).
 * <div [appSortItem]="i" [sortGroup]="group">…</div>
 * With [sortHandleOnly]="true" a drag only starts from an element marked data-sort-handle inside the item,
 * so text fields in the item can still be selected normally. Buttons for keyboard users stay in each page.
 */
@Directive({ selector: '[appSortItem]', standalone: true })
export class SortItem {
  readonly appSortItem = input.required<number>();
  readonly sortGroup = input.required<SortGroup>();
  readonly sortHandleOnly = input(false);
  readonly sortDisabled = input(false);
  private armed = false;

  @HostBinding('attr.draggable') get draggable() {
    return !this.sortDisabled() && (!this.sortHandleOnly() || this.armed) ? 'true' : 'false';
  }
  @HostBinding('class.sort-dragging') get dragging() { return this.sortGroup().from() === this.appSortItem(); }
  @HostBinding('class.sort-over') get over() {
    const g = this.sortGroup();
    return g.from() !== null && g.over() === this.appSortItem() && g.from() !== this.appSortItem();
  }

  @HostListener('pointerdown', ['$event']) arm(event: PointerEvent) {
    this.armed = !this.sortHandleOnly() || !!(event.target as HTMLElement | null)?.closest('[data-sort-handle]');
  }
  @HostListener('pointerup') disarm() { if (this.sortHandleOnly()) this.armed = false; }
  @HostListener('dragstart', ['$event']) start(event: DragEvent) {
    if (this.draggable !== 'true') { event.preventDefault(); return; }
    event.dataTransfer?.setData('text/plain', String(this.appSortItem()));
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    this.sortGroup().from.set(this.appSortItem());
  }
  @HostListener('dragover', ['$event']) dragOver(event: DragEvent) {
    if (this.sortGroup().from() === null) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    this.sortGroup().over.set(this.appSortItem());
  }
  @HostListener('drop', ['$event']) drop(event: DragEvent) {
    if (this.sortGroup().from() === null) return;
    event.preventDefault();
    this.sortGroup().drop(this.appSortItem());
  }
  @HostListener('dragend') end() { this.armed = false; this.sortGroup().reset(); }
}

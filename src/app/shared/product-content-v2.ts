import { Component, ElementRef, computed, inject, input, signal } from '@angular/core';

/** Product page content (version 2): basic-info rows and ordered blocks shown as tabs. */
export interface ContentAttribute { label: string; value: string; }
export type ContentSection = { title: string; kind: 'text'; body: string } | { title: string; kind: 'gallery' };
/** featured: shown on the home page. skinTypes: matched with the storefront skin test results. */
export interface ContentLayout { version: 2; attributes: ContentAttribute[]; sections: ContentSection[]; featured?: boolean; skinTypes?: SkinTypeCode[]; }

export type SkinTypeCode = 'dry' | 'oily' | 'sensitive' | 'normal' | 'combination';
export const SKIN_TYPES: { code: SkinTypeCode; label: string }[] = [
  { code: 'dry', label: '乾性' }, { code: 'oily', label: '油性' }, { code: 'sensitive', label: '敏弱' },
  { code: 'normal', label: '中性' }, { code: 'combination', label: '混合' },
];
/** Skin test result (e.g. 「乾性型肌膚」) to its skin type code. */
export function skinTypeFromResult(result: string): SkinTypeCode | null {
  return SKIN_TYPES.find((s) => result.startsWith(s.label))?.code ?? null;
}
export const skinTypeLabels = (codes: readonly string[] | undefined) =>
  SKIN_TYPES.filter((s) => codes?.includes(s.code)).map((s) => s.label);

export type ContentTemplateKey = 'beauty' | 'food' | 'agriculture' | 'service' | 'mall' | 'blank';
const text = (title: string): ContentSection => ({ title, kind: 'text', body: '' });
const gallery = (title: string): ContentSection => ({ title, kind: 'gallery' });
/** Starting points per product type; admins can rename, add, remove and reorder afterwards. */
export const CONTENT_TEMPLATES: Record<ContentTemplateKey, { label: string; attributes: string[]; sections: ContentSection[] }> = {
  beauty: { label: '美妝保養', attributes: ['容量'], sections: [gallery('產品特色'), text('產品規格'), text('保存方式'), text('使用說明'), text('注意事項')] },
  food: { label: '食品', attributes: ['內容量', '產地'], sections: [gallery('產品特色'), text('成分與營養標示'), text('保存方式'), text('食用方式'), text('注意事項')] },
  agriculture: { label: '農產品', attributes: ['產地', '規格'], sections: [gallery('產品特色'), text('產地與規格'), text('保存方式'), text('食用方式'), text('注意事項')] },
  service: { label: '療程', attributes: ['療程時間'], sections: [gallery('療程介紹'), text('療程流程'), text('適合對象'), text('注意事項')] },
  mall: { label: '點數兌換商品', attributes: [], sections: [gallery('商品介紹'), text('注意事項')] },
  blank: { label: '空白', attributes: [], sections: [] },
};
export function layoutFromTemplate(key: ContentTemplateKey): ContentLayout {
  const t = CONTENT_TEMPLATES[key];
  return { version: 2, attributes: t.attributes.map((label) => ({ label, value: '' })), sections: t.sections.map((s) => ({ ...s })) };
}
/** Template suggested for a business division code. */
export function templateFor(division: string | undefined, kind: 'service' | 'mall' | null = null): ContentTemplateKey {
  if (kind) return kind;
  return division === 'food' ? 'food' : division === 'agriculture' ? 'agriculture' : 'beauty';
}
/** What gets saved: rows without a value and empty text blocks are dropped. */
export function cleanLayout(layout: ContentLayout): ContentLayout | null {
  const attributes = layout.attributes.map((a) => ({ label: a.label.trim(), value: a.value.trim() })).filter((a) => a.label && a.value);
  const sections = layout.sections.map((s) => ({ ...s, title: s.title.trim() }))
    .filter((s) => s.title && (s.kind === 'gallery' || s.body.trim())) as ContentSection[];
  const skinTypes = SKIN_TYPES.map((s) => s.code).filter((c) => layout.skinTypes?.includes(c));
  return attributes.length || sections.length || layout.featured || skinTypes.length
    ? { version: 2, attributes, sections, ...(layout.featured ? { featured: true } : {}), ...(skinTypes.length ? { skinTypes } : {}) }
    : null;
}

/**
 * Basic info (適合膚質 as chips, then the typed rows) for the info column of a storefront detail page.
 * Styled by the global storefront-detail.css (.sf-facts).
 */
@Component({
  selector: 'app-product-facts',
  template: `
    @if (items().length) {
      <dl class="sf-facts">
        @for (r of items(); track r.label) {
          <div><dt>{{ r.label }}</dt><dd>@if (r.chips) { @for (c of r.chips; track c) { <span class="sf-chip">{{ c }}</span> } } @else { {{ r.value }} }</dd></div>
        }
      </dl>
    }`,
})
export class ProductFacts {
  readonly layout = input<ContentLayout | null | undefined>(null);
  /** Rows the page adds itself (e.g. 兌換期限), shown first. */
  readonly extra = input<ContentAttribute[]>([]);
  readonly items = computed(() => {
    const skins = skinTypeLabels(this.layout()?.skinTypes);
    // Admin-entered text may use a full-width slash; the site writes it as " / ".
    const tidy = (s: string) => s.replace(/\s*\uFF0F\s*/g, ' / ');
    const rows = (this.layout()?.attributes ?? []).filter((a) => a.label && a.value && !(skins.length && a.label === '適合膚質'))
      .map((a) => ({ label: tidy(a.label), value: tidy(a.value) }));
    return [
      ...this.extra().map((a) => ({ ...a, chips: null as string[] | null })),
      ...(skins.length ? [{ label: '適合膚質', value: '', chips: skins }] : []),
      ...rows.map((a) => ({ ...a, chips: null as string[] | null })),
    ];
  });
}

/**
 * Storefront product content: basic-info rows, then tabs (one per block). The tab bar stays under the site header
 * while the content is read (a long 產品特色 image strip), and each block ends with a link to the next one. Without a layout it shows
 * the plain description and the introduction images, as before.
 */
@Component({
  selector: 'app-product-content',
  styleUrl: './product-content-v2.css',
  template: `
    @if (layout(); as l) {
      @if (showAttributes() && (rows().length || skins().length)) {
        <dl class="attributes">
          @if (skins().length) { <dt>適合膚質</dt><dd>{{ skins().join('、') }}</dd> }
          @for (a of rows(); track $index) { <dt>{{ a.label }}</dt><dd>{{ a.value }}</dd> }
        </dl>
      }
      @if (visible().length) {
        <nav class="content-tabs" role="tablist" aria-label="商品內容">
          @for (s of visible(); track $index) {
            <button type="button" role="tab" [attr.aria-selected]="active() === $index" [class.on]="active() === $index" (click)="select($index)">{{ s.title }}</button>
          }
        </nav>
        @if (visible()[active()]; as s) {
          <section class="content-panel" role="tabpanel">
            @if (s.kind === 'gallery') {
              @for (url of images(); track url) { <img [src]="url" [alt]="name() + ' ' + s.title" loading="lazy" /> }
            } @else {
              <p class="text">{{ s.body }}</p>
            }
            @if (visible()[active() + 1]; as next) {
              <button type="button" class="next-tab" (click)="select(active() + 1)">{{ next.title }} <span aria-hidden="true">&gt;</span></button>
            }
          </section>
        }
      }
    } @else {
      @if (description()) { <p class="plain">{{ description() }}</p> }
      @if (images().length) { <div class="content-panel">@for (url of images(); track url) { <img [src]="url" [alt]="name() + ' 商品介紹圖片'" loading="lazy" /> }</div> }
    }`,
})
export class ProductContent {
  readonly layout = input<ContentLayout | null | undefined>(null);
  readonly images = input<string[]>([]);
  readonly description = input('');
  readonly name = input('');
  /** Detail pages show the basic info next to the price (app-product-facts) instead. */
  readonly showAttributes = input(true);
  readonly active = signal(0);
  readonly skins = computed(() => skinTypeLabels(this.layout()?.skinTypes));
  /** Basic-info rows; a typed-in 「適合膚質」 row gives way to the checked skin types. */
  readonly rows = computed(() => (this.layout()?.attributes ?? []).filter((a) => !(this.skins().length && a.label === '適合膚質')));
  /** A gallery tab without images is hidden. */
  readonly visible = computed(() => (this.layout()?.sections ?? []).filter((s) => s.kind === 'text' || this.images().length));

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  /**
   * Shows tab i. When the reader had scrolled down into the old content (the tab bar is stuck under the header),
   * the page goes back to the top of the new content so it is read from the start.
   */
  select(i: number) {
    this.active.set(i);
    const bar = this.host.nativeElement.querySelector<HTMLElement>('.content-tabs');
    if (!bar || typeof window === 'undefined') return;
    // On a narrow screen the bar scrolls sideways: keep the chosen name in view.
    const button = bar.querySelectorAll<HTMLElement>('button')[i];
    if (button && bar.scrollWidth > bar.clientWidth) bar.scrollTo?.({ left: Math.max(0, button.offsetLeft - (bar.clientWidth - button.offsetWidth) / 2), behavior: 'smooth' });
    const header = document.querySelector('app-navbar .header')?.getBoundingClientRect().bottom ?? 0;
    const host = this.host.nativeElement.getBoundingClientRect().top;
    const barTop = bar.getBoundingClientRect().top;
    if (barTop > header + 1 || host >= header) return; // the bar is in its own place: nothing to move
    const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Bring the bar back to its own place just under the header. A stuck bar reports its stuck position, so its own
    // place is read from what comes before it (the basic-info rows, or the top of this block).
    const before = bar.previousElementSibling as HTMLElement | null;
    const place = before ? before.getBoundingClientRect().bottom + parseFloat(getComputedStyle(before).marginBottom || '0') : host;
    window.scrollTo({ top: place + window.scrollY - Math.max(0, header), behavior: reduce ? 'auto' : 'smooth' });
  }
}

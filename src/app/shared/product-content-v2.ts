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

/** A 營養標示 table found in a text block: the 每一份量 line, the column heads and the rows. */
export interface NutritionTable { serving: string[]; heads: string[]; rows: { name: string; values: string[]; sub: boolean }[]; }
export type TextPart = { kind: 'text'; text: string } | { kind: 'nutrition'; table: NutritionTable };
/** Lines listed under another item on a Taiwanese nutrition label (飽和脂肪 / 反式脂肪 under 脂肪, 糖 under 碳水化合物). */
const NUTRITION_SUB = /^(飽和脂肪|反式脂肪|單元不飽和脂肪|多元不飽和脂肪|糖|添加糖|膳食纖維)/;
/** Splits a row into cells; a unit typed apart from its number (「196.2 大卡」) and a bracket typed apart from its head (「每份 (50g)」) stay with the cell before. */
function cells(line: string): string[] {
  const out: string[] = [];
  for (const t of line.trim().split(/\s+/)) {
    if (out.length && (/^[(（]/.test(t) || (!/\d/.test(t) && /\d/.test(out[out.length - 1]) && !/[^\d.,%]/.test(out[out.length - 1])))) out[out.length - 1] += /^[(（]/.test(t) ? t : ' ' + t;
    else out.push(t);
  }
  return out;
}
/**
 * Splits a text block into plain text and nutrition tables. A table starts at a line 「營養項目 每份 每100公克」 and takes
 * the following lines that read 「name value value」 (as many values as heads); the 每一份量 / 本包裝含 lines just above
 * it go into the table. Anything else stays as text, so a block that is not laid out this way shows as before.
 */
export function textParts(body: string): TextPart[] {
  const lines = body.split(/\r?\n/);
  const parts: TextPart[] = [];
  let text: string[] = [];
  const flush = () => { const t = text.join('\n').replace(/^\n+|\n+$/g, ''); if (t.trim()) parts.push({ kind: 'text', text: t }); text = []; };
  for (let i = 0; i < lines.length; i++) {
    const head = /^\s*營養項目\s+(.+)$/.exec(lines[i]);
    const heads = head ? cells(head[1]) : [];
    const rows: NutritionTable['rows'] = [];
    let j = i + 1;
    for (; head && heads.length && heads.length <= 3 && j < lines.length; j++) {
      const c = cells(lines[j]);
      if (c.length !== heads.length + 1 || /\d/.test(c[0]) || !c.slice(1).every((v) => /\d/.test(v))) break;
      rows.push({ name: c[0], values: c.slice(1), sub: /^[\s\u3000]/.test(lines[j]) || NUTRITION_SUB.test(c[0]) });
    }
    if (rows.length < 2) { text.push(lines[i]); continue; }
    const serving: string[] = [];
    while (text.length && /每一?份量|本包裝含/.test(text[text.length - 1])) serving.unshift(text.pop()!.trim());
    // The table has its own 營養標示 title: a typed 「【 營養標示 】」 line right above it is not shown twice.
    while (text.length && !text[text.length - 1].trim()) text.pop();
    if (text.length && /^[\s【\[]*營養標示[\s】\]:：]*$/.test(text[text.length - 1])) text.pop();
    flush();
    parts.push({ kind: 'nutrition', table: { serving, heads, rows } });
    i = j - 1;
  }
  flush();
  return parts;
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
              @for (p of parts(s.body); track $index) {
                @if (p.kind === 'text') { <p class="text">{{ p.text }}</p> }
                @else {
                  <table class="nutrition">
                    <caption>營養標示</caption>
                    @if (p.table.serving.length) { <thead class="serving"><tr><td [attr.colspan]="p.table.heads.length + 1">@for (l of p.table.serving; track $index) { <span>{{ l }}</span> }</td></tr></thead> }
                    <thead><tr><th scope="col"></th>@for (h of p.table.heads; track $index) { <th scope="col">{{ h }}</th> }</tr></thead>
                    <tbody>@for (r of p.table.rows; track $index) { <tr [class.sub]="r.sub"><th scope="row">{{ r.name }}</th>@for (v of r.values; track $index) { <td>{{ v }}</td> }</tr> }</tbody>
                  </table>
                }
              }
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
  readonly parts = textParts;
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

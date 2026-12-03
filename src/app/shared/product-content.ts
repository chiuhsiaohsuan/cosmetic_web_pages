// Shared presentation model for the admin editor and public product detail.
export interface ProductLayout {
  version: 1;
  template: string;
  showSkinTypes: boolean;
  attributes: { label: string; value: string }[];
  sections: { title: string; body: string }[];
}
export const PRODUCT_TEMPLATES = [
  {
    id: 'general',
    name: '一般商品',
    skin: false,
    attributes: [],
    sections: ['商品介紹', '商品規格', '注意事項'],
  },
  {
    id: 'skincare',
    name: '保養商品',
    skin: true,
    attributes: ['容量'],
    sections: ['產品規格', '保存方式', '使用說明', '注意事項'],
  },
  {
    id: 'gift',
    name: '禮盒',
    skin: false,
    attributes: ['組合內容', '包裝方式'],
    sections: ['禮盒介紹', '內容物規格', '送禮資訊', '注意事項'],
  },
  {
    id: 'treatment',
    name: '療程 / 服務',
    skin: false,
    attributes: ['服務時間', '服務地點'],
    sections: ['療程介紹', '服務流程', '預約說明', '注意事項'],
  },
  {
    id: 'supplement',
    name: '保健食品',
    skin: false,
    attributes: ['內容量', '原產地'],
    sections: ['成分資訊', '營養標示', '食用方式', '保存方式', '注意事項'],
  },
] as const;
export function newProductLayout(): ProductLayout {
  return {
    version: 1,
    template: 'general',
    showSkinTypes: false,
    attributes: [],
    sections: PRODUCT_TEMPLATES[0].sections.map((title) => ({ title, body: '' })),
  };
}
export function parseProductLayout(raw: unknown): ProductLayout | null {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (
      !v ||
      v.version !== 1 ||
      !PRODUCT_TEMPLATES.some((t) => t.id === v.template) ||
      typeof v.showSkinTypes !== 'boolean' ||
      !Array.isArray(v.attributes) ||
      v.attributes.length > 12 ||
      !Array.isArray(v.sections) ||
      v.sections.length > 16
    )
      return null;
    if (
      v.attributes.some(
        (a: any) =>
          !a ||
          typeof a.label !== 'string' ||
          !a.label.trim() ||
          a.label.length > 60 ||
          typeof a.value !== 'string' ||
          a.value.length > 2000,
      )
    )
      return null;
    if (
      v.sections.some(
        (s: any) =>
          !s ||
          typeof s.title !== 'string' ||
          !s.title.trim() ||
          s.title.length > 80 ||
          typeof s.body !== 'string' ||
          s.body.length > 8000,
      )
    )
      return null;
    if (new TextEncoder().encode(JSON.stringify(v)).length > 60000) return null;
    return structuredClone(v);
  } catch {
    return null;
  }
}
export function legacyProductLayout(p: any): ProductLayout {
  return {
    version: 1,
    template: 'skincare',
    showSkinTypes: true,
    attributes: [],
    sections: [
      { title: '產品規格', body: p.specification || '' },
      { title: '保存方式', body: p.storage || '' },
      { title: '使用說明', body: p.usage || '' },
      { title: '注意事項', body: p.notice || '' },
    ],
  };
}

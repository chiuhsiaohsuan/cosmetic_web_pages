// D2B_PUBLIC_CATALOG_DEMO_ONLY. Explicit synthetic family ownership; never infer a real family from names/variant_group.
import {
  CatalogPage,
  PublicFamily,
  PublicSku,
  PublicDivision,
  PriceSummary,
} from '../app/catalog/catalog-api';
type Spec = [string, string, number, number | null, number, string?];
function family(index: number, name: string, division: string, specs: Spec[]): PublicFamily {
  const skus: PublicSku[] = specs.map(([skuId, label, regular, member, stock, image]) => ({
    skuId,
    code: 'DEMO-SKU-' + skuId,
    label,
    options: { schemaVersion: 1, label },
    regularPrice: regular.toFixed(2),
    memberPrice: member === null ? null : member.toFixed(2),
    imageUrl: '/uploads/' + (image || 'demo-701.svg'),
    status: 'active',
    availability: stock > 0 ? 'available' : 'sold_out',
    maxQuantity: Math.min(stock, 9),
    skuVersion: '1',
    stockVersion: '0',
    checkoutAllowed: false,
  }));
  const available = skus.filter((s) => s.availability === 'available');
  let summary: PriceSummary = {
    kind: 'unavailable',
    basisSkuId: null,
    paired: false,
    regular: null,
    member: null,
  };
  if (available.length) {
    const regular = {
        min: Math.min(...available.map((s) => Number(s.regularPrice))).toFixed(2),
        max: Math.max(...available.map((s) => Number(s.regularPrice))).toFixed(2),
        from: false,
      },
      member = {
        min: Math.min(...available.map((s) => Number(s.memberPrice ?? s.regularPrice))).toFixed(2),
        max: Math.max(...available.map((s) => Number(s.memberPrice ?? s.regularPrice))).toFixed(2),
        from: false,
      };
    const basis = available.find(
        (s) => s.regularPrice === regular.min && (s.memberPrice ?? s.regularPrice) === member.min,
      ),
      diff = regular.min !== regular.max || member.min !== member.max;
    if (basis && diff) {
      regular.from = regular.min !== regular.max;
      member.from = member.min !== member.max;
    }
    summary = {
      kind: !basis ? 'range' : diff ? 'from' : 'single',
      basisSkuId: basis?.skuId || null,
      paired: !!basis,
      regular,
      member,
    };
  }
  const categoryId = division === 'beauty' ? '1' : division === 'food' ? '2' : '3';
  return {
    familyId: (9007199254743000n + BigInt(index)).toString(),
    name,
    description: '合成商品，僅供唯讀規格展示；非公司已核准販售資料。',
    slug: 'demo-family-' + index,
    division,
    group: {
      id: categoryId,
      name: division === 'beauty' ? '保養系列' : division === 'food' ? '食品系列' : '農產系列',
    },
    category: {
      id: categoryId,
      name: division === 'beauty' ? '精華保養' : division === 'food' ? '合成伴手禮' : '合成農產品',
    },
    productKind: 'fixed_physical',
    version: '1',
    imageUrl: skus[0].imageUrl,
    mediaUrls: [],
    variantCount: skus.length,
    labels: skus.map((s) => s.label),
    priceSummary: summary,
    availability: available.length ? 'available' : 'sold_out',
    checkoutAllowed: false,
    skus,
  };
}
export const PUBLIC_CATALOG_DEMO: PublicFamily[] = [
  family(1, '柔潤精華（合成展示）', 'beauty', [
    ['901', '30ml', 1200, 1080, 8, 'demo-serum-30.svg'],
    ['902', '200ml', 4800, 4320, 3, 'demo-serum-200.svg'],
  ]),
  family(2, '同價雙規格（合成展示）', 'beauty', [
    ['911', '50ml', 1600, 1440, 4],
    ['912', '100ml', 1600, 1440, 4],
  ]),
  family(3, '交錯最低價（合成展示）', 'beauty', [
    ['921', '30ml', 1200, 1100, 5],
    ['922', '200ml', 4800, 900, 2],
  ]),
  family(4, '可售起價（合成展示）', 'beauty', [
    ['931', '試用規格・缺貨', 100, 90, 0],
    ['932', '正裝50ml', 1500, 1350, 5],
  ]),
  family(5, '售完精華（合成展示）', 'beauty', [
    ['941', '30ml', 1200, 1080, 0],
    ['942', '200ml', 4800, 4320, 0],
  ]),
  family(6, '伴手禮（合成展示）', 'food', [['1001', '6入禮盒', 800, 720, 4]]),
  family(7, '季節農產（合成展示）', 'agriculture', [['1002', '1kg / 箱', 500, 450, 4]]),
  family(8, '單一規格（合成展示）', 'beauty', [['951', '30ml', 900, 810, 5]]),
  ...Array.from({ length: 6 }, (_, i) =>
    family(i + 9, '日常保養 ' + (i + 1) + '（合成展示）', 'beauty', [
      [
        String(960 + i),
        i === 0 ? '家庭分享補充組・含壓頭與外盒（合成長規格名稱展示）' : '50ml',
        2000 + i * 100,
        1800 + i * 90,
        4,
      ],
    ]),
  ),
];
export const PUBLIC_DIVISIONS_DEMO: PublicDivision[] = [
  {
    divisionId: '1',
    code: 'beauty',
    name: '美妝・保養・美容',
    version: '1',
    groups: [
      { groupId: '1', name: '保養系列', categories: [{ categoryId: '1', name: '精華保養' }] },
    ],
  },
  {
    divisionId: '2',
    code: 'food',
    name: '承檍食品',
    version: '1',
    groups: [
      { groupId: '2', name: '食品系列', categories: [{ categoryId: '2', name: '合成伴手禮' }] },
    ],
  },
  {
    divisionId: '3',
    code: 'agriculture',
    name: '承檍生技・農業生技',
    version: '1',
    groups: [
      { groupId: '3', name: '農產系列', categories: [{ categoryId: '3', name: '合成農產品' }] },
    ],
  },
];
export function demoCatalogPage(query: URLSearchParams, empty = false): CatalogPage {
  let items = structuredClone(PUBLIC_CATALOG_DEMO);
  for (const [key, value] of [
    ['division', query.get('division')],
    ['group', query.get('groupId')],
    ['category', query.get('categoryId')],
  ] as const)
    if (value)
      items = items.filter((f) =>
        key === 'division' ? f.division === value : f[key].id === value,
      );
  const q = (query.get('q') || '').toLowerCase();
  if (q)
    items = items.filter(
      (f) =>
        f.name.toLowerCase().includes(q) || f.skus.some((s) => s.code.toLowerCase().includes(q)),
    );
  const sort = query.get('sort') || 'default';
  items.sort((a, b) => {
    if (sort === 'default') return BigInt(a.familyId) > BigInt(b.familyId) ? -1 : 1;
    const av = a.priceSummary.regular?.min,
      bv = b.priceSummary.regular?.min;
    if (av == null || bv == null)
      return av == null && bv == null
        ? BigInt(a.familyId) < BigInt(b.familyId)
          ? -1
          : 1
        : av == null
          ? 1
          : -1;
    return (
      (Number(av) - Number(bv)) * (sort === 'price-desc' ? -1 : 1) ||
      (BigInt(a.familyId) < BigInt(b.familyId) ? -1 : 1)
    );
  });
  if (empty) items = [];
  const offset = Number((query.get('cursor') || 'demo-0').slice(5)) || 0,
    limit = Number(query.get('limit') || 8);
  return {
    items: items.slice(offset, offset + limit),
    total: String(items.length),
    nextCursor: items.length > offset + limit ? 'demo-' + (offset + limit) : null,
    checkoutAllowed: false,
  };
}

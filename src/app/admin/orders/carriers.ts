/**
 * Carriers the company ships with. Picking one fills 物流業者 and 查件網址 in the shipment form; both stay editable.
 * The tracking pages are the carriers' public lookup pages (the customer types the number there).
 * Please check the links once before launch; a link can be corrected here without any other change.
 */
export interface CarrierPreset { name: string; trackingUrl: string }
export const CARRIERS: readonly CarrierPreset[] = [
  { name: '7-ELEVEN 交貨便', trackingUrl: 'https://eservice.7-11.com.tw/e-tracking/search.aspx' },
  { name: '全家店到店', trackingUrl: 'https://fmec.famiport.com.tw/FP_Entrance/QueryBox' },
  { name: '中華郵政', trackingUrl: 'https://postserv.post.gov.tw/pstmail/main_mail.html' },
  { name: '黑貓宅急便', trackingUrl: 'https://www.t-cat.com.tw/Inquire/Trace.aspx' },
  { name: '宅配通', trackingUrl: 'https://www.e-can.com.tw/search_Goods.aspx' },
  { name: '新竹物流', trackingUrl: 'https://www.hct.com.tw/Search/SearchGoods_n.aspx' },
];
/** Default carrier for the delivery methods created by 「建立預設通路」 (admin-defined codes fall back to none). */
const BY_DELIVERY: Record<string, string> = {
  seven_eleven: '7-ELEVEN 交貨便',
  family_mart: '全家店到店',
  post: '中華郵政',
};
export function carrierForDelivery(code: string | null | undefined): CarrierPreset | null {
  const name = code ? BY_DELIVERY[code] : undefined;
  return CARRIERS.find((c) => c.name === name) ?? null;
}
/** Logistics states an admin can set once the parcel has been handed over (待交寄 is only before dispatch). */
export const AFTER_DISPATCH_STATUSES = ['運送中', '配送中', '已送達', '配送異常', '退回'] as const;

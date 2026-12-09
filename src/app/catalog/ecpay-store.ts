import { environment } from '../../enviroments/enviroment';

/**
 * 綠界物流 store pickup on the checkout page: the shopper leaves for ECPay's store map and comes back to /checkout with
 * the store (?cvs=…). What was typed (delivery method, name, phone) waits in sessionStorage meanwhile.
 */
export type EcpayService = 'UNIMARTC2C' | 'FAMIC2C' | 'HILIFEC2C' | 'TCAT' | 'POST';
export const STORE_SERVICES: readonly EcpayService[] = ['UNIMARTC2C', 'FAMIC2C', 'HILIFEC2C'];
export interface PickedStore { service: EcpayService; id: string; name: string; address: string }
export interface StoreDraft { deliveryCode: string; recipientName: string; phone: string; at: number }

const KEY = 'ecpay-store-draft';
const MAX_AGE_MS = 30 * 60 * 1000;

/** ECPay's name rule: 4–10 width units (a Chinese character counts 2), Chinese or English letters only. */
export function logisticsNameOk(name: string): boolean {
  const s = name.trim();
  if (!/^[\p{Script=Han}A-Za-z ]+$/u.test(s)) return false;
  const width = [...s].reduce((n, ch) => n + (/[⺀-￯]/.test(ch) ? 2 : 1), 0);
  return width >= 4 && width <= 10;
}
export const logisticsPhoneOk = (phone: string) => /^09\d{8}$/.test(phone.replace(/[\s-]/g, ''));
export const LOGISTICS_NAME_HINT = '物流規定：姓名須為 2～5 個中文字或 4～10 個英文字母，不可含數字或符號；手機須為 09 開頭的 10 碼。';

export function mapUrl(service: EcpayService, mobile: boolean): string {
  return `${environment.apiUrl}/logistics/ecpay/map?service=${encodeURIComponent(service)}${mobile ? '&mobile=1' : ''}`;
}

export function saveDraft(draft: Omit<StoreDraft, 'at'>, storage: Storage | null = safeSession()): void {
  try { storage?.setItem(KEY, JSON.stringify({ ...draft, at: Date.now() })); } catch { /* private mode: the shopper retypes */ }
}
/** The waiting draft (once: it is removed), if it is recent. */
export function takeDraft(storage: Storage | null = safeSession()): StoreDraft | null {
  try {
    const raw = storage?.getItem(KEY);
    storage?.removeItem(KEY);
    const d = raw ? JSON.parse(raw) : null;
    if (!d || typeof d.deliveryCode !== 'string' || typeof d.at !== 'number' || Date.now() - d.at > MAX_AGE_MS) return null;
    return { deliveryCode: d.deliveryCode, recipientName: String(d.recipientName ?? ''), phone: String(d.phone ?? ''), at: d.at };
  } catch { return null; }
}
/** The store in ?cvs= (base64url JSON written by the API), or null when it does not look right. */
export function decodePickedStore(value: string | null): PickedStore | null {
  if (!value || value.length > 2000) return null;
  try {
    const b64 = value.replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
    const s = JSON.parse(new TextDecoder().decode(bytes));
    if (!STORE_SERVICES.includes(s?.service) || !/^[A-Za-z0-9]{1,9}$/.test(s.id ?? '') || typeof s.name !== 'string' || !s.name.trim()) return null;
    return { service: s.service, id: s.id, name: s.name.trim().slice(0, 100), address: String(s.address ?? '').trim().slice(0, 200) };
  } catch { return null; }
}
function safeSession(): Storage | null {
  try { return typeof sessionStorage === 'undefined' ? null : sessionStorage; } catch { return null; }
}

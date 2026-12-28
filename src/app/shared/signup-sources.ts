/** 註冊問卷 得知管道 (schema 086): the stored value and what members and admins see. */
export const SIGNUP_SOURCES = [
  { value: 'friend', label: '親友介紹' },
  { value: 'social', label: '社群媒體' },
  { value: 'onsite', label: '現場體驗' },
  { value: 'other', label: '其他' },
] as const;
export type SignupSource = (typeof SIGNUP_SOURCES)[number]['value'];

/** 「社群媒體」, 「其他：路過看到」, or '' when the member was never asked (registered before 086). */
export function signupSourceLabel(source: string | null | undefined, note?: string | null): string {
  const found = SIGNUP_SOURCES.find((s) => s.value === source);
  if (!found) return '';
  return found.value === 'other' && note ? `其他：${note}` : found.label;
}

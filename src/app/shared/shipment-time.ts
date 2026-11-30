// A timezone-less historical DATETIME is not evidence of a UTC instant.
export function shipmentTimeLabel(value: string | null | undefined, missing: string): string {
  if (!value) return missing;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    return `${value.replace('T', ' ')}（時區未驗證）`;
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '時間格式異常（未轉換）';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)?.value;
  return `${get('year')}/${get('month')}/${get('day')} ${get('hour')}:${get('minute')}:${get('second')}（台北）`;
}

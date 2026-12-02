/** Conversão entre ISO (API) e o valor dos campos <input type="datetime-local"> no horário local. */
const pad = (n: number) => String(n).padStart(2, '0');

export const isoToLocal = (iso: string | null | undefined) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
export const localToIso = (v: string) => (v ? new Date(v).toISOString() : '');

/** Meia-noite local de hoje + n dias. */
export const dayStart = (offsetDays = 0) => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + offsetDays);
  return d;
};
export const dateInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

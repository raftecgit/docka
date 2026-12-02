/**
 * Datas e horas no fuso da instalação (não no do navegador): a grade mostra o horário do terminal.
 */

const parts = (d: Date, tz: string) =>
  Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  ) as Record<string, string>;

/** Minutos que o fuso está à frente do UTC naquele instante. */
const offsetMin = (d: Date, tz: string) => {
  const p = parts(d, tz);
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(d.getTime() / 1000) * 1000) / 60000;
};

/** "YYYY-MM-DD" de hoje no fuso. */
export const todayIn = (tz: string) => {
  const p = parts(new Date(), tz);
  return `${p.year}-${p.month}-${p.day}`;
};

/** Soma dias a "YYYY-MM-DD". */
export const addDays = (ymd: string, n: number) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

/** Dia da semana (0 = domingo) de "YYYY-MM-DD". */
export const weekday = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

/** "HH:MM" do instante no fuso; meia-noite do dia seguinte vira "24:00" quando pedido. */
export const hm = (iso: string, tz: string, endOfDay = false) => {
  const p = parts(new Date(iso), tz);
  const h = p.hour === '24' ? '00' : p.hour;
  return endOfDay && h === '00' && p.minute === '00' ? '24:00' : `${h}:${p.minute}`;
};

/** Instante ISO → valor de <input type="datetime-local"> no fuso. */
export const isoToZoned = (iso: string | null, tz: string) => {
  if (!iso) return '';
  const p = parts(new Date(iso), tz);
  return `${p.year}-${p.month}-${p.day}T${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
};

/** Valor de <input type="datetime-local"> no fuso → instante ISO. */
export const zonedToIso = (local: string, tz: string) => {
  if (!local) return '';
  const asUtc = new Date(`${local}:00Z`);
  const first = new Date(asUtc.getTime() - offsetMin(asUtc, tz) * 60000);
  // segunda passada acerta a virada de horário de verão
  return new Date(asUtc.getTime() - offsetMin(first, tz) * 60000).toISOString();
};

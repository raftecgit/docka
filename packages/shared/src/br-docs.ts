import { onlyDigits } from './cnpj';

/** CPF: 11 dígitos com os dois dígitos verificadores. */
export function isValidCpf(value: string): boolean {
  const d = onlyDigits(value);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  for (const len of [9, 10]) {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i);
    const dv = ((sum * 10) % 11) % 10;
    if (dv !== Number(d[len])) return false;
  }
  return true;
}

/** 12345678909 → 123.456.789-09 (parcial enquanto digita). */
export function formatCpf(value: string): string {
  const d = onlyDigits(value).slice(0, 11);
  return d
    .replace(/^(\d{3})(\d)/, '$1.$2')
    .replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3')
    .replace(/\.(\d{3})(\d)/, '.$1-$2');
}

/** Número de registro da CNH (11 dígitos), algoritmo do Denatran. */
export function isValidCnh(value: string): boolean {
  const d = onlyDigits(value);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  let v = 0;
  for (let i = 0, j = 9; i < 9; i++, j--) v += Number(d[i]) * j;
  let dsc = 0;
  let dv1 = v % 11;
  if (dv1 >= 10) {
    dv1 = 0;
    dsc = 2;
  }
  v = 0;
  for (let i = 0, j = 1; i < 9; i++, j++) v += Number(d[i]) * j;
  const x = v % 11;
  let dv2 = x >= 10 ? 0 : x - dsc;
  if (dv2 < 0) dv2 += 11;
  if (dv2 >= 10) dv2 = 0;
  return `${dv1}${dv2}` === d.slice(9);
}

/** RENAVAM: 11 dígitos (os antigos, de 9, recebem zeros à esquerda). */
export function isValidRenavam(value: string): boolean {
  let d = onlyDigits(value);
  if (d.length === 9) d = '00' + d;
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const seq = '3298765432';
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += Number(d[i]) * Number(seq[i]);
  let dv = (sum * 10) % 11;
  if (dv === 10) dv = 0;
  return dv === Number(d[10]);
}

/** Placa: só letras e números, em maiúsculas ("abc-1d23" → "ABC1D23"). */
export const normalizePlate = (value: string): string => value.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Placa brasileira: padrão antigo (ABC1234) ou Mercosul (ABC1D23). */
export const isValidPlate = (value: string): boolean => /^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(normalizePlate(value));

/** ABC1234 → ABC-1234; Mercosul fica sem hífen (ABC1D23). */
export function formatPlate(value: string): string {
  const p = normalizePlate(value);
  return /^[A-Z]{3}[0-9]{4}$/.test(p) ? `${p.slice(0, 3)}-${p.slice(3)}` : p;
}

/** Dias até a data (negativo = vencido). Datas no formato AAAA-MM-DD. */
export function daysUntil(isoDate: string | null | undefined, today = new Date()): number | null {
  if (!isoDate) return null;
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
  const target = Date.UTC(y, m - 1, d);
  const now = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((target - now) / 86400000);
}

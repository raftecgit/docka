/**
 * Tabela NCM (Nomenclatura Comum do Mercosul), importada do Classif/Siscomex.
 * Capítulo = 2 dígitos, posição = 4, subposição = 5 e 6, item = 7, subitem = 8.
 * Mercadoria só usa subitem (8 dígitos).
 */

export interface NcmCode {
  code: string;
  level: number;
  description: string;
  /** Caminho completo (capítulo › posição › … › subitem). */
  fullText: string;
  startDate: string | null;
  endDate: string | null;
  legalAct: string | null;
  expired: boolean;
  /** Quantos níveis abaixo (para navegar). */
  children?: number;
}

export interface NcmDetail extends NcmCode {
  path: { code: string; description: string }[];
  children: number;
  items: NcmCode[];
  /** Mercadorias deste cliente com este código (ou abaixo dele). */
  products: number;
}

export interface NcmImportInfo {
  importedAt: string;
  userName: string | null;
  fileName: string | null;
  tableDate: string | null;
  legalAct: string | null;
  total: number;
  added: number;
  changed: number;
  expired: number;
  fullTable: boolean;
}

export interface NcmStatus {
  total: number;
  leaves: number;
  expired: number;
  last: NcmImportInfo | null;
  canImport: boolean;
  /** Mercadorias deste cliente com NCM que não existe ou deixou de valer. */
  issues: { id: string; code: string; name: string; ncm: string; problem: 'unknown' | 'expired' }[];
}

/** 09011110 → 0901.11.10 (capítulo 09 → 09; posição 0901 → 0901; 090111 → 0901.11). */
export function formatNcm(code: string | null | undefined): string {
  const c = String(code ?? '').replace(/\D/g, '');
  if (c.length <= 4) return c;
  if (c.length <= 6) return `${c.slice(0, 4)}.${c.slice(4)}`;
  return `${c.slice(0, 4)}.${c.slice(4, 6)}.${c.slice(6)}`;
}

/** Mínimo de subitens para o arquivo ser tratado como tabela completa (aí os códigos que sumiram vencem). */
export const NCM_FULL_TABLE_MIN = 5000;

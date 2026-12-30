import type { SheetId } from '../engine/import-sheet-handler.interface';
import { normalizeText, parseDecimal } from './row-validator';
import { isRoleLabel } from './validators/user';

/** What a row error says about its row, apart from its message. */
export interface RowEvidence {
  /** Which record the row is. */
  subject?: string;
  /** The text of the failing cell; absent for a password or without field. */
  value?: string;
}

/** Who already holds a key: a row of the file, or else a stored record. */
export interface KeyOwner {
  name: string;
  row?: number;
}

const MAX_SHOWN = 120;

/**
 * The cells of a users sheet that may travel in a response, and when: only what
 * reads as an email or as a role. Anything else may be a password typed in the
 * wrong column, and a name cannot be told from one.
 */
const USER_CELLS: Record<string, (text: string) => boolean> = {
  email: (text) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text),
  role: isRoleLabel,
  name: () => false,
};

const cut = (text: string) => text.slice(0, MAX_SHOWN);

/** A cell as the person would write it: sent back, it must read the same. */
function cellText(cell: unknown): string {
  if (typeof cell !== 'number') return normalizeText(cell);
  const text = String(cell);
  // `1.125` reads as a thousand; a last zero keeps it a decimal.
  return parseDecimal(text) === cell ? text : `${text}0`;
}

/** The cells of a row that a response may carry: never a password. */
function shownCells(
  sheetId: SheetId,
  cells: Record<string, unknown>,
): Record<string, string> {
  const shown: Record<string, string> = {};
  for (const [field, cell] of Object.entries(cells)) {
    if (field === 'password') continue;
    const text = cellText(cell);
    if (sheetId === 'usuarios') {
      const fits = USER_CELLS[field];
      if (!fits || (text && !fits(text))) continue;
    }
    shown[field] = text;
  }
  return shown;
}

/**
 * The evidence of a row error, from the cells as the file has them. `known` is
 * the stored product of the row, for a file that does not name it.
 */
export function rowEvidence(
  sheetId: SheetId,
  cells: Record<string, unknown>,
  field?: string,
  known?: { name: string; sku: string },
): RowEvidence {
  const shown = shownCells(sheetId, cells);
  const name = shown.name || known?.name;
  const key = {
    productos: shown.sku || known?.sku || shown.barcode,
    clientes: shown.documentNumber,
    proveedores: shown.documentNumber,
    usuarios: shown.email,
  }[sheetId];
  const subject = [
    name && cut(name),
    key && (name ? `(${cut(key)})` : cut(key)),
  ]
    .filter(Boolean)
    .join(' ');

  return {
    ...(subject ? { subject } : {}),
    ...(field && field in shown ? { value: cut(shown[field]) } : {}),
    // A column the file does not bring reads as empty; what a users sheet
    // withholds is left unsaid.
    ...(field && sheetId !== 'usuarios' && !(field in cells)
      ? { value: '' }
      : {}),
  };
}

/** The written cells a person can edit, to fill the form that corrects a row. */
export function editableCells(
  sheetId: SheetId,
  cells: Record<string, unknown>,
  fields: string[],
): Record<string, string> {
  const shown = shownCells(sheetId, cells);
  return Object.fromEntries(
    fields.flatMap((field) =>
      shown[field] ? [[field, shown[field]] as const] : [],
    ),
  );
}

/** A duplicate, naming who holds the key. `record` is what a stored one is. */
export function clashMessage(
  key: string,
  value: string,
  owner: KeyOwner,
  record: string,
): string {
  const taken = `${key} «${value}» ya`;
  if (!owner.row) return `${taken} es ${record} registrado «${owner.name}».`;
  const name = owner.name ? ` (${owner.name})` : '';
  return `${taken} está en la fila ${owner.row}${name}.`;
}

import type { RowError } from '../../engine/import-sheet-handler.interface';
import {
  findExcelError,
  normalizeLookupKey,
  normalizeText,
} from '../row-validator';
import { clashMessage, type KeyOwner } from '../evidence';
import { lookupLabel, valueLabels } from '../labels';

/** Recognized supplier account types (mirrors the `SupplierAccountType` enum). */
export const SUPPLIER_ACCOUNT_TYPES = ['SAVINGS', 'CHECKING'] as const;

export type SupplierAccountType = (typeof SUPPLIER_ACCOUNT_TYPES)[number];

const ACCOUNT_TYPE_LABELS = valueLabels<SupplierAccountType>({
  SAVINGS: ['Ahorros'],
  CHECKING: ['Corriente'],
});

/** Normalized supplier import data after validation. */
export interface SupplierImportData {
  name: string;
  documentNumber: string;
  accountType?: SupplierAccountType;
  email?: string;
  phone?: string;
  address?: string;
  contactName?: string;
  bank?: string;
  accountNumber?: string;
}

export type SupplierValidationResult =
  | { ok: true; data: SupplierImportData }
  | { ok: false; error: RowError };

/**
 * Validates a single mapped Proveedores row before creation.
 *
 * `existingDocuments` holds normalized lookup keys of document numbers already
 * present in the organization, which enforces the org-unique documentNumber
 * constraint during an import.
 */
export function validateSupplierRow(
  mapped: Record<string, unknown>,
  existingDocuments: ReadonlyMap<string, KeyOwner>,
): SupplierValidationResult {
  const excelError = findExcelError(mapped);
  if (excelError) {
    return { ok: false, error: excelError };
  }

  const name = normalizeText(mapped.name);
  const documentNumber = normalizeText(mapped.documentNumber);
  const email = normalizeText(mapped.email) || undefined;
  const phone = normalizeText(mapped.phone) || undefined;
  const address = normalizeText(mapped.address) || undefined;
  const contactName = normalizeText(mapped.contactName) || undefined;
  const bank = normalizeText(mapped.bank) || undefined;
  const accountNumber = normalizeText(mapped.accountNumber) || undefined;
  const rawAccountType = normalizeText(mapped.accountType);

  const mappedData: Record<string, unknown> = {
    name,
    documentNumber,
    email,
    phone,
    address,
    contactName,
    bank,
    accountNumber,
    accountType: rawAccountType,
  };

  if (!name) {
    return {
      ok: false,
      error: {
        errorCode: 'EMPTY_NAME',
        message: 'Falta el nombre. Escribe cómo se llama el proveedor.',
        field: 'name',
        mappedData,
      },
    };
  }

  if (!documentNumber) {
    return {
      ok: false,
      error: {
        errorCode: 'EMPTY_DOCUMENT',
        message:
          'Falta el número de documento. Escríbelo, por ejemplo 900123456-7.',
        field: 'documentNumber',
        mappedData,
      },
    };
  }

  const documentKey = normalizeLookupKey(documentNumber);
  const owner = existingDocuments.get(documentKey);
  if (owner) {
    return {
      ok: false,
      error: {
        errorCode: 'DUPLICATE_DOCUMENT',
        message: clashMessage(
          'El documento',
          documentNumber,
          owner,
          'del proveedor',
        ),
        field: 'documentNumber',
        mappedData,
      },
    };
  }

  const accountType = rawAccountType
    ? lookupLabel(ACCOUNT_TYPE_LABELS, rawAccountType)
    : undefined;

  if (rawAccountType && !accountType) {
    return {
      ok: false,
      error: {
        errorCode: 'INVALID_ACCOUNT_TYPE',
        message:
          'No es un tipo de cuenta. Escribe Ahorros o Corriente, o deja la celda vacía.',
        field: 'accountType',
        mappedData: { ...mappedData },
      },
    };
  }

  return {
    ok: true,
    data: {
      name,
      documentNumber,
      ...(accountType ? { accountType } : {}),
      ...(email ? { email } : {}),
      ...(phone ? { phone } : {}),
      ...(address ? { address } : {}),
      ...(contactName ? { contactName } : {}),
      ...(bank ? { bank } : {}),
      ...(accountNumber ? { accountNumber } : {}),
    },
  };
}

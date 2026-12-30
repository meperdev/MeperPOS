import type { RowError } from '../../engine/import-sheet-handler.interface';
import {
  findExcelError,
  normalizeLookupKey,
  normalizeText,
} from '../row-validator';
import { clashMessage, type KeyOwner } from '../evidence';
import { lookupLabel, valueLabels } from '../labels';

/** Recognized customer segments (mirrors the `CustomerSegment` Prisma enum). */
export const CUSTOMER_SEGMENTS = [
  'VIP',
  'FREQUENT',
  'OCCASIONAL',
  'INACTIVE',
] as const;

export type CustomerSegment = (typeof CUSTOMER_SEGMENTS)[number];

const SEGMENT_LABELS = valueLabels<CustomerSegment>({
  VIP: [],
  FREQUENT: ['Frecuente'],
  OCCASIONAL: ['Ocasional'],
  INACTIVE: ['Inactivo'],
});

/** Segment applied when a row does not specify one. */
export const DEFAULT_CUSTOMER_SEGMENT: CustomerSegment = 'OCCASIONAL';

/** Normalized customer import data after validation. */
export interface CustomerImportData {
  name: string;
  documentType: string;
  documentNumber: string;
  segment: CustomerSegment;
  email?: string;
  phone?: string;
  address?: string;
  referencia?: string;
  placaMoto?: string;
}

export type CustomerValidationResult =
  | { ok: true; data: CustomerImportData }
  | { ok: false; error: RowError };

/**
 * Validates a single mapped Clientes row before creation.
 *
 * `existingDocuments` holds normalized lookup keys of document numbers already
 * present in the organization (in the database plus this file), which is how
 * the org-unique documentNumber constraint is enforced during an import.
 */
export function validateCustomerRow(
  mapped: Record<string, unknown>,
  existingDocuments: ReadonlyMap<string, KeyOwner>,
): CustomerValidationResult {
  const excelError = findExcelError(mapped);
  if (excelError) {
    return { ok: false, error: excelError };
  }

  const name = normalizeText(mapped.name);
  const documentType = normalizeText(mapped.documentType).toUpperCase();
  const documentNumber = normalizeText(mapped.documentNumber);
  const email = normalizeText(mapped.email) || undefined;
  const phone = normalizeText(mapped.phone) || undefined;
  const address = normalizeText(mapped.address) || undefined;
  const referencia = normalizeText(mapped.referencia) || undefined;
  const placaMoto = normalizeText(mapped.placaMoto) || undefined;
  const rawSegment = normalizeText(mapped.segment);

  const mappedData: Record<string, unknown> = {
    name,
    documentType,
    documentNumber,
    email,
    phone,
    address,
    referencia,
    placaMoto,
    segment: rawSegment,
  };

  if (!name) {
    return {
      ok: false,
      error: {
        errorCode: 'EMPTY_NAME',
        message: 'Falta el nombre. Escribe cómo se llama el cliente.',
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
          'Falta el número de documento. Escríbelo, por ejemplo 1032456789.',
        field: 'documentNumber',
        mappedData,
      },
    };
  }

  if (!documentType) {
    return {
      ok: false,
      error: {
        errorCode: 'EMPTY_DOCUMENT_TYPE',
        message:
          'Falta el tipo de documento. Escríbelo, por ejemplo CC, NIT, CE o TI.',
        field: 'documentType',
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
          'del cliente',
        ),
        field: 'documentNumber',
        mappedData,
      },
    };
  }

  const segment = rawSegment
    ? lookupLabel(SEGMENT_LABELS, rawSegment)
    : DEFAULT_CUSTOMER_SEGMENT;

  if (!segment) {
    return {
      ok: false,
      error: {
        errorCode: 'INVALID_SEGMENT',
        message:
          'No es un segmento. Escribe VIP, Frecuente, Ocasional o Inactivo, o deja la celda vacía.',
        field: 'segment',
        mappedData: { ...mappedData },
      },
    };
  }

  return {
    ok: true,
    data: {
      name,
      documentType,
      documentNumber,
      segment,
      ...(email ? { email } : {}),
      ...(phone ? { phone } : {}),
      ...(address ? { address } : {}),
      ...(referencia ? { referencia } : {}),
      ...(placaMoto ? { placaMoto } : {}),
    },
  };
}

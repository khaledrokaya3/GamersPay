import { ErrorCode, type ImportRowInput } from '../../../shared';
import { DomainError } from '../../../shared-kernel/domain-error';

const MAX_BYTES = 2_000_000;

export function assertImportFile(
  file: { size: number; originalname: string; buffer: Buffer } | undefined,
): {
  kind: 'txt' | 'csv' | 'xlsx';
  buffer: Buffer;
} {
  if (!file || file.size === 0) {
    throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400, [
      { path: 'file', code: 'required' },
    ]);
  }
  if (file.size > MAX_BYTES) {
    throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400, [
      { path: 'file', code: 'too_large' },
    ]);
  }
  const name = file.originalname.toLowerCase();
  const kind = name.endsWith('.xlsx')
    ? 'xlsx'
    : name.endsWith('.csv')
      ? 'csv'
      : name.endsWith('.txt')
        ? 'txt'
        : null;
  if (!kind) {
    throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400, [
      { path: 'file', code: 'type' },
    ]);
  }
  const header = file.buffer.subarray(0, 4).toString('hex');
  if (kind === 'xlsx' && !header.startsWith('504b0304') && !header.startsWith('504b0506')) {
    throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400, [
      { path: 'file', code: 'magic' },
    ]);
  }
  if (kind !== 'xlsx' && (header.startsWith('4d5a') || header.startsWith('7f454c46'))) {
    throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400, [
      { path: 'file', code: 'magic' },
    ]);
  }
  return { kind, buffer: file.buffer };
}

export function rowsFromText(text: string, kind: 'txt' | 'csv'): ImportRowInput[] {
  const source = text.replace(/^\uFEFF/, '');
  if (kind === 'txt') {
    return source
      .split(/\r?\n/)
      .map((code, index) => ({ line: index + 1, code }))
      .filter((row) => row.code.trim() !== '');
  }
  const lines = source.split(/\r?\n/).filter((line) => line.trim() !== '');
  const first = splitCsvLine(lines[0] ?? '').map((cell) => cell.trim().toLowerCase());
  const hasHeader = first[0] === 'code';
  const body = hasHeader ? lines.slice(1) : lines;
  return body.map((line, index) => {
    const cells = splitCsvLine(line);
    return {
      line: (hasHeader ? 2 : 1) + index,
      code: cells[0] ?? '',
      cost: cells[1] ?? null,
      expiry: cells[2] ?? null,
    };
  });
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') {
      if (quoted && line[index + 1] === '"') {
        current += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
      continue;
    }
    if (char === ',' && !quoted) {
      cells.push(current);
      current = '';
      continue;
    }
    current += char ?? '';
  }
  cells.push(current);
  return cells.map((cell) => cell.trim());
}

export async function rowsFromXlsx(buffer: Buffer): Promise<ImportRowInput[]> {
  const { Workbook } = await import('exceljs');
  const workbook = new Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) return [];
  const rows: ImportRowInput[] = [];
  sheet.eachRow((row, rowNumber) => {
    const values = [1, 2, 3].map((column) => cellText(row.getCell(column).value));
    if (rowNumber === 1 && values[0]?.toLowerCase() === 'code') return;
    rows.push({
      line: rowNumber,
      code: values[0] ?? '',
      cost: values[1] ?? null,
      expiry: values[2] ?? null,
    });
  });
  return rows.filter((row) => row.code.trim() !== '');
}

function cellText(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object' && 'text' in value && typeof value.text === 'string')
    return value.text;
  if (typeof value === 'object' && 'result' in value) return cellText(value.result);
  return '';
}

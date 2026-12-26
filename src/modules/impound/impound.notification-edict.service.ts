const fields = ['occurrenceNumber', 'occurrenceDate', 'owner', 'creditor', 'plate', 'chassis', 'brand', 'model', 'color'] as const;
type Field = typeof fields[number];
export type NoticeEdictSource = Record<Field, string | null> & { readonly hasLien: boolean };

export function buildNoticeEdictPreview(month: string, rows: readonly NoticeEdictSource[]) {
  const items = rows.map((row) => {
    const values = { occurrenceNumber: row.occurrenceNumber, occurrenceDate: row.occurrenceDate, owner: row.owner,
      creditor: row.hasLien ? row.creditor : 'não se aplica', plate: row.plate, chassis: row.chassis,
      brand: row.brand, model: row.model, color: row.color };
    const missingFields = fields.filter((field) => !values[field]?.trim());
    return { ...values, missingFields };
  });
  const incompleteRows = items.filter((item) => item.missingFields.length > 0).length;
  return { month, items, totalRecords: items.length, incompleteRows, hasIncompleteRequiredFields: incompleteRows > 0 };
}

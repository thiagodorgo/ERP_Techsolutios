export interface CsvRecord {
  readonly cells: string[];
  readonly closedQuotes: boolean;
}

export function parseCsv(csv: string, delimiter: "," | ";" = ",", strict = false): CsvRecord[] {
  const rows: CsvRecord[] = [];
  let current = "";
  let row: string[] = [];
  let inQuotes = false;
  let closedField = false;
  let malformedRow = false;
  const input = csv.replace(/^\uFEFF/, "");

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    const next = input[index + 1];

    if (char === '"' && inQuotes && next === '"') {
      current += '"';
      index += 1;
      continue;
    }

    if (char === '"') {
      if (strict && !inQuotes && (current.length > 0 || closedField)) malformedRow = true;
      inQuotes = !inQuotes;
      closedField = !inQuotes;
      continue;
    }

    if (char === delimiter && !inQuotes) {
      row.push(current);
      current = "";
      closedField = false;
      continue;
    }

    if ((char === "\n" || char === "\r") && !inQuotes) {
      if (strict && char === "\r" && next !== "\n") malformedRow = true;
      if (char === "\r" && next === "\n") index += 1;
      row.push(current);
      rows.push({ cells: row, closedQuotes: !malformedRow });
      current = "";
      row = [];
      closedField = false;
      malformedRow = false;
      continue;
    }

    if (strict && closedField) malformedRow = true;
    current += char;
  }

  row.push(current);
  rows.push({ cells: row, closedQuotes: !inQuotes && !malformedRow });

  return rows;
}

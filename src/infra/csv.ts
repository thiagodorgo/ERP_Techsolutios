export interface CsvRecord {
  readonly cells: string[];
  readonly closedQuotes: boolean;
}

export function parseCsv(csv: string, delimiter: "," | ";" = ","): CsvRecord[] {
  const rows: CsvRecord[] = [];
  let current = "";
  let row: string[] = [];
  let inQuotes = false;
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
      inQuotes = !inQuotes;
      continue;
    }

    if (char === delimiter && !inQuotes) {
      row.push(current);
      current = "";
      continue;
    }

    if ((char === "\n" || char === "\r") && !inQuotes) {
      if (char === "\r" && next === "\n") index += 1;
      row.push(current);
      rows.push({ cells: row, closedQuotes: !inQuotes });
      current = "";
      row = [];
      continue;
    }

    current += char;
  }

  row.push(current);
  rows.push({ cells: row, closedQuotes: !inQuotes });

  return rows;
}

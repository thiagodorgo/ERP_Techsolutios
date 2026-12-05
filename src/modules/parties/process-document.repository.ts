import { randomUUID } from "node:crypto";

import type {
  ListProcessDocumentPrintsInput,
  ListProcessDocumentPrintsResult,
  ProcessDocumentPrint,
  RegisterProcessDocumentPrintInput,
} from "./process-document.types.js";

// B-LEG-M08-06 — repositório do registro de impressão. APPEND-ONLY: a interface não tem update nem
// delete (no banco, o trigger process_document_prints_block_mutation recusa UPDATE/DELETE com
// restrict_violation). Cada impressão é uma linha; reimprimir registra de novo (não é sync mobile,
// portanto não há idempotência por client_action_id).
export interface ProcessDocumentPrintRepository {
  create(input: RegisterProcessDocumentPrintInput): Promise<ProcessDocumentPrint>;
  listByProcess(input: ListProcessDocumentPrintsInput): Promise<ListProcessDocumentPrintsResult>;
  countByProcess(tenantId: string, processId: string): Promise<number>;
  reset?(): void;
}

// Ordem estável: printed_at DESC, id DESC (§4.1). `before` pagina por printed_at.
function byNewestFirst(left: ProcessDocumentPrint, right: ProcessDocumentPrint): number {
  const delta = right.printedAt.getTime() - left.printedAt.getTime();
  if (delta !== 0) return delta;
  return right.id < left.id ? -1 : right.id > left.id ? 1 : 0;
}

export class InMemoryProcessDocumentPrintRepository implements ProcessDocumentPrintRepository {
  private readonly rows: ProcessDocumentPrint[] = [];
  private lastPrintedAt = 0;

  async create(input: RegisterProcessDocumentPrintInput): Promise<ProcessDocumentPrint> {
    // Impressões seguidas no mesmo milissegundo ficariam empatadas e a ordem estável cairia só no id
    // (aleatório). O dublê de memória garante printed_at estritamente crescente — determinismo do
    // dublê, nenhuma asserção afrouxada; no Postgres quem desempata é o próprio (printed_at, id).
    const now = Date.now();
    this.lastPrintedAt = now > this.lastPrintedAt ? now : this.lastPrintedAt + 1;
    const row: ProcessDocumentPrint = { ...input, id: randomUUID(), printedAt: new Date(this.lastPrintedAt) };
    this.rows.push(row);
    return row;
  }

  async listByProcess(input: ListProcessDocumentPrintsInput): Promise<ListProcessDocumentPrintsResult> {
    const before = input.before?.getTime();
    const matched = this.rows
      .filter((row) => row.tenantId === input.tenantId && row.processId === input.processId)
      .filter((row) => before === undefined || row.printedAt.getTime() < before)
      .sort(byNewestFirst);
    const rows = matched.slice(0, input.limit);
    return { rows, nextBefore: rows.length === input.limit ? rows[rows.length - 1]!.printedAt : null };
  }

  async countByProcess(tenantId: string, processId: string): Promise<number> {
    return this.rows.filter((row) => row.tenantId === tenantId && row.processId === processId).length;
  }

  reset(): void {
    this.rows.length = 0;
    this.lastPrintedAt = 0;
  }
}

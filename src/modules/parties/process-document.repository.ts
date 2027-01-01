import { randomUUID } from "node:crypto";

import type { PartyDataAccess } from "./party.types.js";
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
  // NG-1 (junta do PR #828): a linha de impressão e a trilha de acesso a dado pessoal nascem na MESMA
  // transação — se a trilha falhar, a impressão não fica.
  createWithAccessLog(
    input: RegisterProcessDocumentPrintInput,
    access: Omit<PartyDataAccess, "id" | "accessedAt" | "legalBasis" | "retentionUntil">,
  ): Promise<ProcessDocumentPrint>;
  listByProcess(input: ListProcessDocumentPrintsInput): Promise<ListProcessDocumentPrintsResult>;
  countByProcess(tenantId: string, processId: string): Promise<number>;
  reset?(): void;
}

// Ordem estável: printed_at DESC, id DESC (§4.1). O cursor `before` pagina por (printed_at, id).
function byNewestFirst(left: ProcessDocumentPrint, right: ProcessDocumentPrint): number {
  const delta = right.printedAt.getTime() - left.printedAt.getTime();
  if (delta !== 0) return delta;
  return right.id < left.id ? -1 : right.id > left.id ? 1 : 0;
}

export type PrintAccessLogWriter = (access: Omit<PartyDataAccess, "id" | "accessedAt" | "legalBasis" | "retentionUntil">) => Promise<unknown>;

export class InMemoryProcessDocumentPrintRepository implements ProcessDocumentPrintRepository {
  private readonly rows: ProcessDocumentPrint[] = [];
  private lastPrintedAt = 0;

  constructor(
    private readonly writeAccessLog?: PrintAccessLogWriter,
    private readonly readTermPrints?: (tenantId: string, processId: string) => Promise<readonly ProcessDocumentPrint[]>,
  ) {}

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

  async createWithAccessLog(
    input: RegisterProcessDocumentPrintInput,
    access: Omit<PartyDataAccess, "id" | "accessedAt" | "legalBasis" | "retentionUntil">,
  ): Promise<ProcessDocumentPrint> {
    if (!this.writeAccessLog) {
      throw new Error("InMemoryProcessDocumentPrintRepository: writer da trilha de acesso não injetado; o registro composto é fail-closed.");
    }
    const row = await this.create(input);
    try {
      await this.writeAccessLog(access);
    } catch (error) {
      const index = this.rows.indexOf(row);
      if (index >= 0) this.rows.splice(index, 1);
      throw error;
    }
    return row;
  }

  async listByProcess(input: ListProcessDocumentPrintsInput): Promise<ListProcessDocumentPrintsResult> {
    const cursor = input.before;
    const cursorTime = cursor ? new Date(cursor.printedAt).getTime() : undefined;
    const termPrints = await this.readTermPrints?.(input.tenantId, input.processId) ?? [];
    const matched = [...this.rows, ...termPrints]
      .filter((row) => row.tenantId === input.tenantId && row.processId === input.processId)
      .filter((row) => {
        if (cursorTime === undefined || !cursor) return true;
        const time = row.printedAt.getTime();
        return time < cursorTime || (time === cursorTime && row.id < cursor.id);
      })
      .sort(byNewestFirst);
    const rows = matched.slice(0, input.limit);
    const last = rows[rows.length - 1];
    return {
      rows,
      nextBefore:
        rows.length === input.limit && last ? { printedAt: last.printedAt.toISOString(), id: last.id } : null,
    };
  }

  async countByProcess(tenantId: string, processId: string): Promise<number> {
    const termPrints = await this.readTermPrints?.(tenantId, processId) ?? [];
    return this.rows.filter((row) => row.tenantId === tenantId && row.processId === processId).length + termPrints.length;
  }

  // Semeia a linha COMO VEIO (printed_at inclusive) para provar a paginação no mesmo instante — o
  // create do dublê força printed_at estritamente crescente e não produz empates.
  seedPrintForTests(row: ProcessDocumentPrint): void {
    this.rows.push(row);
  }

  reset(): void {
    this.rows.length = 0;
    this.lastPrintedAt = 0;
  }
}

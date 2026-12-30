import { randomUUID } from "node:crypto";

import type { BillingReportQuery } from "./billing/billing.validators.js";
import type { MonthlyAuthorityFilters } from "./monthly-authority.validators.js";
import { JOB_TTL_MS } from "./report.service.js";
import type { ReportExportFile } from "./report.types.js";
import type { ProcessExportKind } from "./report.process.types.js";

// B-LEG-M13-02 — loja de jobs de exportacao DOS RELATORIOS NOVOS. O TTL e reusado do M13-01 e o dono
// do job e a tripla tenant+usuario+tipo (kind). Um id de job do relatorio financeiro NAO baixa por
// aqui (T-14), e um job de outro tenant/usuario retorna null antes de expor qualquer arquivo (M13).
export type ExportJobKind = ProcessExportKind | "financial_titles" | "billing" | "auction_pickups" | "monthly_authority_console" | "monthly_authority_portal" | "release_queue" | "payment_receipts" | "process_sheet";
// B-LEG-M13-04 — visão do Faturamento gravada ao enfileirar. Jobs antigos sem visão exigem nova exportação.
export type ExportJobView = BillingReportQuery["view"];
export type ExportJob = {
  readonly tenantId: string;
  readonly userId: string;
  readonly kind: ExportJobKind;
  readonly status: "queued" | "ready" | "failed";
  readonly expiresAt: number;
  readonly file?: ReportExportFile;
  readonly scopeKey?: string;
  readonly view?: ExportJobView;
  readonly monthlyFilters?: MonthlyAuthorityFilters;
};

export class ExportJobStore {
  private readonly jobs = new Map<string, ExportJob>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  enqueue(tenantId: string, userId: string, kind: ExportJobKind, scopeKey?: string, view?: ExportJobView, monthlyFilters?: MonthlyAuthorityFilters): string {
    const jobId = randomUUID();
    this.jobs.set(jobId, {
      tenantId, userId, kind, scopeKey, view, monthlyFilters, status: "queued", expiresAt: this.now() + JOB_TTL_MS,
    });
    return jobId;
  }

  get(jobId: string, actor: { readonly tenantId: string; readonly userId: string }, kind: ExportJobKind): ExportJob | null {
    const job = this.jobs.get(jobId);
    if (!job || job.expiresAt <= this.now()) return null;
    if (job.tenantId !== actor.tenantId || job.userId !== actor.userId || job.kind !== kind) return null;
    return job;
  }

  markReady(jobId: string, file: ReportExportFile): void {
    const job = this.jobs.get(jobId);
    if (job) this.jobs.set(jobId, { ...job, status: "ready", file });
  }

  markFailed(jobId: string): void {
    const job = this.jobs.get(jobId);
    if (job) this.jobs.set(jobId, { ...job, status: "failed" });
  }

  discard(jobId: string): void {
    this.jobs.delete(jobId);
  }

  reset(): void {
    this.jobs.clear();
  }
}

export interface ExportExecutor {
  schedule(task: () => Promise<void>): void;
}

export class ImmediateExportExecutor implements ExportExecutor {
  schedule(task: () => Promise<void>): void { setImmediate(() => { void task(); }); }
}

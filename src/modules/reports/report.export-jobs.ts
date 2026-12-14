import { randomUUID } from "node:crypto";

import { JOB_TTL_MS } from "./report.service.js";
import type { ReportExportFile } from "./report.types.js";
import type { ProcessExportKind } from "./report.process.types.js";

// B-LEG-M13-02 — loja de jobs de exportacao DOS RELATORIOS NOVOS. O TTL e reusado do M13-01 e o dono
// do job e a tripla tenant+usuario+tipo (kind). Um id de job do relatorio financeiro NAO baixa por
// aqui (T-14), e um job de outro tenant/usuario retorna null antes de expor qualquer arquivo (M13).
export type ProcessExportJob = {
  readonly tenantId: string;
  readonly userId: string;
  readonly kind: ProcessExportKind;
  readonly status: "queued" | "ready" | "failed";
  readonly expiresAt: number;
  readonly file?: ReportExportFile;
};

export class ExportJobStore {
  private readonly jobs = new Map<string, ProcessExportJob>();

  enqueue(tenantId: string, userId: string, kind: ProcessExportKind): string {
    const jobId = randomUUID();
    this.jobs.set(jobId, { tenantId, userId, kind, status: "queued", expiresAt: Date.now() + JOB_TTL_MS });
    return jobId;
  }

  get(jobId: string, actor: { readonly tenantId: string; readonly userId: string }, kind: ProcessExportKind): ProcessExportJob | null {
    const job = this.jobs.get(jobId);
    if (!job || job.expiresAt <= Date.now()) return null;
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

  reset(): void {
    this.jobs.clear();
  }
}
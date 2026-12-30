import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { toFiscalDocumentDto, toIssuedNfseDto, toFiscalDocumentReadDto, toFiscalDocumentOriginDto, toFiscalDocumentListDto, toFiscalDocumentPageItemDto } from "./fiscal.dto.js";
import { safeAmountCents } from "./fiscal-document.repository.js";
import { loadFiscalReportLogo, renderFiscalDocumentReport } from "./fiscal-document-report.js";
import { CteCancelRefusedError } from "./cte-cancel.service.js";
import type { FiscalDocumentService } from "./fiscal-document.service.js";

const readsPersonalData = (actor: { readonly permissions: readonly string[] }): boolean => actor.permissions.includes("parties:read_personal");

export type FiscalDocumentServiceResolver = () => Promise<FiscalDocumentService>;

// B-LEG-M07-02a — controle do documento fiscal. Auditoria só com IDs opacos, ação, status e tempo
// (allowlist do plano §2): nada de tomador, documento, endereço, segredo ou tenant_id.
export class FiscalDocumentController {
  constructor(private readonly resolveService: FiscalDocumentServiceResolver) {}

  async issue(request: Request) {
    const [service, actor] = await this.context(request);
    const result = await service.issue(actor, this.target(request), request.body ?? {});
    await this.audit(request, "fiscal.document.issue_requested", result.document.id, {
      status: result.document.status,
      replayed: result.replayed,
    });
    return { status: 202, data: toIssuedNfseDto(result.document) };
  }

  async eligibility(request: Request) {
    const [service, actor] = await this.context(request);
    const result = await service.issueEligibility(actor, this.target(request), request.query);
    const { status, canManageSelectedYard } = result;
    if (status === "pending") {
      const { code, reason, message } = result.error;
      return { status: 422, body: { error: { code, reason, message }, data: { status, canManageSelectedYard } } };
    }
    const data = status === "reserved"
      ? { status, canManageSelectedYard, document: toIssuedNfseDto(result.document) }
      : { status, canManageSelectedYard };
    return { status: 200, body: { data } };
  }

  async status(request: Request) {
    const [service, actor] = await this.context(request);
    const document = await service.status(actor, this.target(request));
    await this.audit(request, "fiscal.document.read", document.id, { status: document.status });
    return { status: 200, data: toFiscalDocumentDto(document) };
  }

  async read(request: Request, includeOrigin: boolean) {
    const [service, actor] = await this.context(request);
    const document = await service.read(actor, String(request.params.documentId));
    await this.audit(request, "fiscal.document.read", document.id, { status: document.status });
    return {
      status: 200,
      data: {
        ...toFiscalDocumentReadDto(document, await service.readCapabilities(actor, document)),
        ...(includeOrigin ? { origin: toFiscalDocumentOriginDto(document) } : {}),
      },
    };
  }

  async refresh(request: Request) {
    const [service, actor] = await this.context(request);
    const document = await service.refresh(actor, String(request.params.documentId));
    await this.audit(request, "fiscal.document.refresh", document.id, { status: document.status });
    return { status: 200, data: this.actionData(actor.permissions, document) };
  }

  async cancel(request: Request) {
    const [service, actor] = await this.context(request);
    const result = await service.cancel(actor, String(request.params.documentId), request.body ?? {}).catch(async (error: unknown) => {
      if (error instanceof CteCancelRefusedError) {
        await recordRequestAuditBestEffort(request, {
          action: "fiscal.cte.cancel_refused", resourceType: "fiscal_document", resourceId: error.documentId,
          outcome: "failure", severity: "info", metadata: { status: "CONFIRMED", replayed: error.replayed },
        });
      }
      throw error;
    });
    if ("kind" in result) {
      const { document, cancelPending, replayed } = result;
      await this.audit(request, cancelPending ? "fiscal.cte.cancel_pending" : "fiscal.cte.cancelled", document.id, {
        status: result.document.status, replayed: result.replayed, // CTE_CANCEL_AUDIT_ALLOWLIST
      });
      const data = actor.permissions.includes("fiscal_documents:read")
        ? { ...document, cancelPending, replayed }
        : { id: document.id, status: document.status };
      return { status: cancelPending ? 202 : 200, data };
    }
    await this.audit(request, "fiscal.document.cancel_requested", result.document.id, {
      status: result.document.status, replayed: result.replayed,
    });
    return { status: 202, data: this.actionData(actor.permissions, result.document) };
  }

  async archive(request: Request) {
    const [service, actor] = await this.context(request);
    const result = await service.archiveRejected(actor, String(request.params.documentId), request.body ?? {});
    await this.audit(request, "fiscal.document.archived", result.document.id, {
      status: result.document.status, replayed: result.replayed,
    });
    return { status: 200, data: this.actionData(actor.permissions, result.document) };
  }

  async fetchPdf(request: Request) {
    const [service, actor] = await this.context(request);
    const result = await service.fetchPdf(actor, this.target(request));
    await this.audit(request, "fiscal.document.print_requested", result.document.id, { status: result.document.status });
    return result;
  }

  async printById(request: Request) {
    const [service, actor] = await this.context(request);
    const result = await service.fetchPdfById(actor, String(request.params.id));
    await this.audit(request, "fiscal.document.print_requested", result.document.id, { status: result.document.status });
    return result;
  }

  async report(request: Request, format: "data" | "pdf" = "data") {
    const [service, actor] = await this.context(request);
    const page = await service.reportFiscalDocuments(actor, request.query ?? {});
    const filterNames = ["status", "issued_from", "issued_to", "q", "sort", "yard_id", "yardId", "branch_id", "jurisdiction_profile_id", "processId", "archived"];
    const filters = Object.fromEntries(filterNames.flatMap((key) => typeof request.query[key] === "string" ? [[key, request.query[key]]] : []));
    const { q, ...auditFilters } = filters;
    const data = {
      filters,
      generated_at: new Date().toISOString(),
      items: page.items.map((item) => ({
        ...toFiscalDocumentPageItemDto(item, readsPersonalData(actor)), amount_cents: safeAmountCents(item.totalAmount),
      })),
      total_amount_cents: page.totalAmountCents,
      total_items: page.pagination.totalItems,
    };
    const yardId = page.selectedYardId ?? data.items[0]?.yardId;
    const file = format === "pdf" ? {
      body: renderFiscalDocumentReport(data, yardId ? await loadFiscalReportLogo(requireTenantContext(request), yardId) : undefined),
      fileName: "documentos-fiscais.pdf",
    } : undefined;
    await this.audit(request, "fiscal.document.report", "report", {
      count: page.pagination.totalItems,
      format,
      filters: auditFilters,
      hasSearch: Boolean(q?.trim()),
    });
    return { status: 200, data, file };
  }

  async daily(request: Request) {
    const [service, actor] = await this.context(request);
    const { days, previous, ...period } = await service.dailyFiscalDocuments(actor, request.query ?? {});
    const total = (value: { readonly totalItems: number; readonly totalAmountCents: number }) => ({ total_items: value.totalItems, total_amount_cents: value.totalAmountCents });
    return {
      status: 200,
      data: {
        from: period.from, to: period.to, ...total(period),
        days: days.map((day) => ({ date: day.date, total_items: day.count, total_amount_cents: day.amountCents })),
        previous: { from: previous.from, to: previous.to, ...total(previous) },
      },
    };
  }

  async issueCte(request: Request) {
    const [service, actor] = await this.context(request);
    return service.issueCte(actor, String(request.params.processId), request.body);
  }

  async readCteTransport(request: Request) {
    const [service, actor] = await this.context(request);
    return { status: 200, data: await service.readCteTransport(actor, String(request.params.processId)) };
  }

  async confirmCteTransport(request: Request) {
    const [service, actor] = await this.context(request);
    return { status: 200, data: await service.confirmCteTransport(actor, String(request.params.processId), request.body) };
  }

  async listCteForProcess(request: Request) {
    const [service, actor] = await this.context(request);
    return { status: 200, data: await service.listCteForProcess(actor, String(request.params.processId)) };
  }

  async listForProcess(request: Request) {
    const [service, actor] = await this.context(request);
    const rows = await service.listForProcess(actor, String(request.params.processId));
    return { status: 200, data: rows.map((row) => row.documentType === "CTE" ? row : toFiscalDocumentListDto(row)) };
  }

  async list(request: Request) {
    const [service, actor] = await this.context(request);
    const page = await service.listFiscalDocuments(actor, request.query ?? {});
    return {
      status: 200,
      data: { items: page.items.map((item) => toFiscalDocumentPageItemDto(item, readsPersonalData(actor))), summary: page.summary, filteredSummary: page.filteredSummary, pagination: page.pagination, total_amount_cents: page.totalAmountCents },
    };
  }

  async summarizeForProcesses(request: Request) {
    const [service, actor] = await this.context(request);
    const raw = typeof request.query.processIds === "string" ? request.query.processIds.split(",") : [];
    return { status: 200, data: await service.summarizeForProcesses(actor, raw) };
  }

  async readNfseForProcess(request: Request) {
    const [service, actor] = await this.context(request);
    return { status: 200, data: await service.readNfseForProcess(actor, String(request.params.processId)) };
  }

  async readNfseSummary(request: Request) {
    const [service, actor] = await this.context(request);
    return { status: 200, data: await service.readNfseSummary(actor, request.query.yard_id) };
  }

  private actionData(permissions: readonly string[], document: import("./fiscal-document.types.js").FiscalDocument) {
    return permissions.includes("fiscal_documents:read")
      ? toFiscalDocumentReadDto(document)
      : { id: document.id, status: document.status };
  }

  private target(request: Request) {
    return { processId: String(request.params.processId), chargeId: String(request.params.chargeId) };
  }

  private async context(request: Request) {
    const tenantContext = requireTenantContext(request);
    return [await this.resolveService(), {
      ...tenantContext,
      email: request.actor?.email,
      authType: request.actor?.authType,
    }] as const;
  }

  private audit(request: Request, action: string, resourceId: string, metadata: Record<string, unknown>) {
    return recordRequestAuditBestEffort(request, { action, resourceType: "fiscal_document", resourceId, outcome: "success", severity: "info", metadata });
  }
}

import type { Request } from "express";
import { titleOperationScreenDirections } from "../financial-titles/financial-title.access.js";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { readDeniedPermissions } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toFinancialAccountBalanceDto, toFinancialEntryDto, toFinancialEntryListDto, toFinancialStatementDto } from "./financial-entry.dto.js";
import { FinancialEntryError, type FinancialEntry } from "./financial-entry.types.js";
import type { FinancialEntryService } from "./financial-entry.service.js";
import { parseAbatementReason, parseOptionalAbatementAmount, parseOptionalUndoReason } from "./financial-entry.validators.js";

export type FinancialEntryServiceResolver = () => Promise<FinancialEntryService>;

export class FinancialEntryController {
  constructor(private readonly resolveService: FinancialEntryServiceResolver) {}

  async postingYards(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return { data: await service.postingYards(actor, readRouteParam(request.params.financialAccountId)) };
  }

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);
    return { body: toFinancialEntryListDto(result) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    // B-GRV-AVULSO-REENVIO — reenvio da mesma chave devolve o detentor (200 + replayed:true) em vez
    // de duplicar dinheiro; dados diferentes na mesma chave → 409 client_action_conflict opaco.
    const outcome = await service.createOrReplay(actor, request.body ?? {});
    // Auditoria só do lançamento CRIADO: o replay não gera uma segunda auditoria (T-01 conta 1).
    if (!outcome.replayed) await this.audit(request, "financial_entry.created", outcome.entry);
    const data = toFinancialEntryDto(outcome.entry);
    // O sendResult serializa `body ?? { data }` — `replayed` só chega ao cliente DENTRO de body
    // (o arquivo de rotas está fora do escopo deste bloco).
    return outcome.replayed ? { status: 200, body: { data, replayed: true } } : { status: 201, data };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.get(actor, readRouteParam(request.params.financialEntryId));
    return { data: toFinancialEntryDto(item) };
  }

  async update(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const item = await service.update(actor, readRouteParam(request.params.financialEntryId), body);
    await this.audit(request, "financial_entry.updated", item);
    return { data: toFinancialEntryDto(item) };
  }

  async delete(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    // DELETE = exclusão LÓGICA: 200 com o registro já com deleted_at carimbado (active=false).
    const body = (request.body ?? {}) as Record<string, unknown>;
    const item = await service.delete(actor, readRouteParam(request.params.financialEntryId), body);
    await this.audit(request, "financial_entry.deleted", item, parseOptionalUndoReason(body.reason));
    return { data: toFinancialEntryDto(item) };
  }

  async reverse(request: Request) {
    const [service, context] = await this.resolveServiceWithActor(request);
    const actor = { ...context, deniedPermissions: readDeniedPermissions(context) };
    const body = (request.body ?? {}) as Record<string, unknown>;
    const item = await service.reverse(actor, readRouteParam(request.params.financialEntryId), body);
    await this.audit(request, "financial_entry.reversed", item, parseOptionalUndoReason(body.reason));
    return { status: 201, data: toFinancialEntryDto(item) };
  }

  async reconcile(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const { entry: item, delegated } = await service.reconcileWithOutcome(actor, readRouteParam(request.params.financialEntryId), body);
    await this.auditReconcile(request, item, delegated);
    return { data: toFinancialEntryDto(item) };
  }

  // B-SAN3-12a (§4.4) — `{ canUnreconcile, delegatedToFinance }` para o ator.
  async reconciliationPolicy(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return { data: await service.reconciliationPolicy(actor) };
  }

  // B-SAN3-12a (§4.5) — `{ groupBy, currency, timezone, items }`, sem tenant_id.
  async aggregate(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return { data: await service.aggregate(actor, request.query as Record<string, unknown>) };
  }

  async payTitle(request: Request) {
    const [service, context] = await this.resolveServiceWithActor(request);
    const actor = { ...context, deniedPermissions: readDeniedPermissions(context) };
    const screenedDirections = titleOperationScreenDirections(actor);
    const body = (request.body ?? {}) as Record<string, unknown>;
    let item: FinancialEntry;
    try {
      item = await service.payTitle({ ...actor, screenedDirections }, readRouteParam(request.params.financialTitleId), body);
    } catch (error) {
      // B-SAN3-12a (§4.2) — o 422 `title_has_pending_cheque` leva o PRÓXIMO PASSO no corpo (`details`): os cheques
      // pendentes, o valor, "unlink_cheque" e a permissão exigida. O envelope comum (code/reason/message) não muda.
      if (error instanceof FinancialEntryError && error.details !== undefined) {
        return {
          status: error.statusCode,
          body: { error: { code: error.code, reason: error.reason, message: error.message, details: error.details } },
        };
      }
      throw error;
    }
    // Q12 M04-03 (P-DESCONTO-AUDITORIA-SEM-VALOR) — a baixa com abatimento audita o VALOR abatido e o
    // MOTIVO (sem dado pessoal; o ator já vive no contexto da trilha). Sem abatimento, o metadado continua
    // só a "forma" do lançamento ({direction, payment_method}). Os valores são re-lidos do corpo validado
    // pelo serviço acima (idempotente: a baixa só chega aqui depois de o serviço aceitar o corpo).
    const abatementAmount = parseOptionalAbatementAmount(body.abatement_amount ?? body.abatementAmount);
    const abatementReason = abatementAmount > 0 ? parseAbatementReason(body.abatement_reason ?? body.abatementReason, true) : undefined;
    await recordRequestAuditBestEffort(request, buildTitleSettlementAudit(item, abatementAmount, abatementReason));
    return { status: 201, data: toFinancialEntryDto(item) };
  }

  async balance(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.balance(actor, readRouteParam(request.params.financialAccountId));
    return { data: toFinancialAccountBalanceDto(result) };
  }

  // B-LEG-M04-04 F1 — extrato com saldo corrente por linha e totais do recorte (leitura, sem auditoria de
  // escrita). A query string inteira vai ao serviço; o DTO molda o wire camelCase.
  async statement(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.statement(actor, readRouteParam(request.params.financialAccountId), request.query as Record<string, unknown>);
    return { data: toFinancialStatementDto(result) };
  }

  // §2.8 — metadados SEM tenant_id nem valores sensíveis (nada de amount/description). Só a "forma" do
  // lançamento: {direction, payment_method} e, ao desfazer com motivo escrito, a justificativa (molde de `cheque.title_unlinked`).
  private async audit(request: Request, action: string, item: FinancialEntry, justification?: string): Promise<void> {
    await recordRequestAuditBestEffort(request, {
      action,
      resourceType: "financial_entry",
      resourceId: item.id,
      outcome: "success",
      severity: justification === undefined ? "info" : "warning",
      metadata: { direction: item.direction, payment_method: item.paymentMethod, ...(justification === undefined ? {} : { justification }) },
    });
  }

  // §2.8 — metadados SEM tenant_id nem valores sensíveis (nada de reconciliation_ref, texto/ref externa do
  // extrato). Só a "forma" da conciliação: {reconciled, divergence_type}.
  private async auditReconcile(request: Request, item: FinancialEntry, delegated: boolean): Promise<void> {
    await recordRequestAuditBestEffort(request, buildReconcileAudit(item, delegated));
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}

/**
 * Entrada de auditoria da conciliação (pura, testável sem banco). B-SAN3-12a (§4.4): DESFAZER sai com severidade
 * `warning` (desfaz um metadado, o dinheiro não anda) e com `delegated: true` quando passou pela política da
 * organização (R4 do plano — a "permissão" por política fica auditada no uso).
 */
export function buildReconcileAudit(item: FinancialEntry, delegated: boolean) {
  return {
    // pós-análise B2: a ação distingue conciliar de desconciliar (trilha de auditoria — RN-AUD-005).
    action: item.reconciled ? "financial_entry.reconciled" : "financial_entry.unreconciled",
    resourceType: "financial_entry",
    resourceId: item.id,
    outcome: "success" as const,
    severity: item.reconciled ? ("info" as const) : ("warning" as const),
    metadata: item.reconciled
      ? { reconciled: item.reconciled, divergence_type: item.divergenceType ?? null }
      : { reconciled: item.reconciled, divergence_type: item.divergenceType ?? null, delegated },
  };
}

/**
 * Entrada de auditoria da baixa de título (pura, testável sem banco). Q12 M04-03
 * (P-DESCONTO-AUDITORIA-SEM-VALOR): quando há abatimento, o metadado carrega o VALOR abatido e o
 * MOTIVO — sem dado pessoal (nada de tenant_id, ator/e-mail ou texto do lançamento além do motivo).
 * Sem abatimento, o metadado continua só a "forma" ({direction, payment_method}), como antes.
 */
export function buildTitleSettlementAudit(item: FinancialEntry, abatementAmount: number, abatementReason: string | undefined) {
  return {
    action: "financial_entry.title_settled",
    resourceType: "financial_entry",
    resourceId: item.id,
    outcome: "success" as const,
    severity: "info" as const,
    metadata: abatementAmount > 0
      ? { direction: item.direction, payment_method: item.paymentMethod, abatement_amount: abatementAmount, abatement_reason: abatementReason ?? null }
      : { direction: item.direction, payment_method: item.paymentMethod },
  };
}

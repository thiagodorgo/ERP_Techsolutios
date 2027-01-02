import { Router, type NextFunction, type Request, type Response } from "express";
import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import type { Role } from "../core-saas/permissions/catalog.js";
import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission, requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute, readRouteParam } from "../core-saas/routes/http.js";
import { CashOutLimitService } from "./cash-out-limit.js";
import { CashOutPaymentService } from "./cash-out-payment.service.js";
import { CashOutReviewService } from "./cash-out-review.service.js";
import { FinancialCashSessionError } from "./financial-cash-session.service.js";

export type CashOutServiceResolver = () => Promise<Pick<CashOutPaymentService, "register" | "reverse" | "reverseClosed">>;
export type CashOutLimitServiceResolver = () => Promise<Pick<CashOutLimitService, "read" | "write">>;
export type CashOutReviewServiceResolver = () => Promise<Pick<CashOutReviewService, "approve" | "reject" | "listPending">>;

// CONCERTO G1 (D-DONO-2712-SAIDA-ERRADA-GAVETA-FECHADA, decisoes-dono.md:3421) — a decisão do dono é
// literal: SÓ o Financeiro corrige saída errada de gaveta fechada. A chave `financial_entries:reverse`
// sozinha não basta, porque `tenant_admin` também a recebe; a ação exige AINDA um dos perfis do
// Financeiro: `finance` (canônico) ou `legacy_finance` (o Financeiro trazido do sistema antigo).
// Qualquer outro perfil, mesmo com a chave, recebe 403 com motivo próprio — no mesmo desenho do
// `requireRole` do rbac.middleware.ts (código FORBIDDEN, reason próprio, auditoria de negativa).
const FINANCE_CORRECTION_PROFILES: readonly Role[] = ["finance", "legacy_finance"];

function requireFinanceCorrectionProfile(request: Request, response: Response, next: NextFunction): void {
  const roles = request.tenantContext?.roles ?? [];
  if (roles.some((role) => FINANCE_CORRECTION_PROFILES.includes(role))) {
    next();
    return;
  }
  void recordRequestAuditBestEffort(request, {
    action: "permission.denied",
    resourceType: "http_route",
    resourceId: `${request.method} ${request.path}`,
    outcome: "denied",
    severity: "warning",
    metadata: { reason: "finance_profile_required", requiredRoles: [...FINANCE_CORRECTION_PROFILES], roles },
  });
  response.status(403).json({
    error: {
      code: "FORBIDDEN",
      reason: "finance_profile_required",
      message: `One of these financial profiles is required: ${FINANCE_CORRECTION_PROFILES.join(", ")}.`,
    },
  });
}

/** Não montar no app até a F2 instalar a permissão definitiva e suas concessões. */
export function createCashOutRouter(resolveService: CashOutServiceResolver = defaultService, resolveLimit: CashOutLimitServiceResolver = defaultLimitService, resolveReview: CashOutReviewServiceResolver = defaultReviewService): Router {
  const router = Router();
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());
  const limitGate = [requirePermission("charging:settle"), requirePermission("screen:impound_settlement"), requirePermission("charging:cash_out_approve")]; // CASH_OUT_APPROVE_GATE
  router.get("/yard-cash-sessions/cash-out-limit", ...limitGate, handleAsyncRoute(async (request, response) => {
    const value = await (await resolveLimit()).read(requireTenantContext(request));
    response.json({ data: { limit_cents: value } });
  }));
  router.patch("/yard-cash-sessions/cash-out-limit", ...limitGate, handleAsyncRoute(async (request, response) => {
    const value = await (await resolveLimit()).write(requireTenantContext(request), (request.body ?? {}) as Record<string, unknown>);
    response.json({ data: { limit_cents: value } });
  }));
  router.get("/yard-cash-sessions/cash-outs/pending", ...limitGate, handleAsyncRoute(async (request, response) => {
    const page = await (await resolveReview()).listPending(requireTenantContext(request), request.query as Record<string, unknown>);
    response.json({ data: page });
  }));
  router.post("/yard-cash-sessions/cash-outs/:cashOutId/approve", ...limitGate, handleAsyncRoute(async (request, response) => {
    const body = request.body ?? {};
    if (typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 0) {
      throw new FinancialCashSessionError(400, "invalid_body_field", "Campo não reconhecido no corpo.");
    }
    const result = await (await resolveReview()).approve(requireTenantContext(request), reviewId(readRouteParam(request.params.cashOutId)));
    response.json({ data: { id: result.id, status: result.status, entry: result.entryId ? { id: result.entryId } : null } });
  }));
  router.post("/yard-cash-sessions/cash-outs/:cashOutId/reject", ...limitGate, handleAsyncRoute(async (request, response) => {
    const result = await (await resolveReview()).reject(requireTenantContext(request), reviewId(readRouteParam(request.params.cashOutId)), (request.body ?? {}) as Record<string, unknown>);
    response.json({ data: { id: result.id, status: result.status } });
  }));
  router.post("/yard-cash-sessions/cash-outs/:cashOutId/reverse",
    requirePermission("charging:settle"), requirePermission("screen:impound_settlement"), requirePermission("charging:cash_out"),
    handleAsyncRoute(async (request, response) => {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await (await resolveService()).reverse(requireTenantContext(request), reviewId(readRouteParam(request.params.cashOutId)), body);
      await recordRequestAuditBestEffort(request, { action: "cash_out.reversed", resourceType: "cash_out", resourceId: result.id, outcome: "success", severity: "info", metadata: { reason: typeof body.reason === "string" ? body.reason.trim() : "", counter_entry_id: result.counterEntryId } });
      response.json({ data: { id: result.id, status: result.status, entryId: result.entryId ?? null, counterEntryId: result.counterEntryId ?? null } });
    }),
  );
  // D-DONO-2712-SAIDA-ERRADA-GAVETA-FECHADA — correção EXCLUSIVA do contexto Financeiro: saída paga de
  // gaveta JÁ FECHADA, por ação própria, com motivo obrigatório. Perfil canônico `finance` (a chave do
  // estorno financeiro existente; nenhuma chave nova). O módulo da rota e o alcance de pátio são decididos
  // no servidor; o fechamento não muda (o contra-lançamento nasce sem sessão). O estorno do balcão (acima)
  // e a porta financeira genérica seguem preservados.
  router.post("/yard-cash-sessions/cash-outs/:cashOutId/finance-reverse",
    requirePermission("financial_entries:reverse"), // CASH_OUT_FINANCE_CORRECTION_GATE
    requireFinanceCorrectionProfile, // G1: só finance/legacy_finance, mesmo com a chave
    handleAsyncRoute(async (request, response) => {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await (await resolveService()).reverseClosed(requireTenantContext(request), reviewId(readRouteParam(request.params.cashOutId)), body);
      await recordRequestAuditBestEffort(request, { action: "cash_out.finance_reversed", resourceType: "cash_out", resourceId: result.id, outcome: "success", severity: "info", metadata: { reason: typeof body.reason === "string" ? body.reason.trim() : "", counter_entry_id: result.counterEntryId } });
      response.json({ data: { id: result.id, status: result.status, entryId: result.entryId ?? null, counterEntryId: result.counterEntryId ?? null } });
    }),
  );
  // A chave de registro é exigida além do portão comum do balcão.
  router.post("/yard-cash-sessions/:cashSessionId/cash-outs",
    requirePermission("charging:settle"),
    requirePermission("screen:impound_settlement"),
    requirePermission("charging:cash_out"), // CASH_OUT_REGISTER_GATE
    handleAsyncRoute(async (request, response) => {
      const sessionId = readRouteParam(request.params.cashSessionId);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId)) {
        throw new FinancialCashSessionError(400, "invalid_cash_session_id", "Caixa inválido.");
      }
      const result = await (await resolveService()).register(requireTenantContext(request), sessionId, (request.body ?? {}) as Record<string, unknown>);
      response.status(result.status === "pending" ? 202 : 201).json({ data: {
        id: result.id, status: result.status, entry: result.entryId ? { id: result.entryId } : null,
        ...(result.limit ? { limit_cents: result.limit.limitCents, used_today_cents: Number(result.limit.usedCents) } : {}),
      } });
    }),
  );
  return router;
}

let servicePromise: Promise<CashOutPaymentService> | undefined;
function defaultService(): Promise<CashOutPaymentService> {
  servicePromise ??= Promise.all([
    import("../../database/prisma.js"),
    import("./financial-cash-session-prisma.repository.js"),
  ]).then(([database, repository]) => new CashOutPaymentService(new repository.PrismaCashOutPaymentUow(database.prisma)));
  return servicePromise;
}

let limitServicePromise: Promise<CashOutLimitService> | undefined;
function defaultLimitService(): Promise<CashOutLimitService> {
  limitServicePromise ??= Promise.all([
    import("../../database/prisma.js"),
    import("./financial-cash-session-prisma.repository.js"),
  ]).then(([database, repository]) => new CashOutLimitService(new repository.PrismaCashOutLimitUow(database.prisma)));
  return limitServicePromise;
}

function reviewId(value: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new FinancialCashSessionError(400, "invalid_cash_out_id", "Saída inválida.");
  }
  return value;
}

let reviewServicePromise: Promise<CashOutReviewService> | undefined;
function defaultReviewService(): Promise<CashOutReviewService> {
  reviewServicePromise ??= Promise.all([
    import("../../database/prisma.js"),
    import("./financial-cash-session-prisma.repository.js"),
  ]).then(([database, repository]) => new CashOutReviewService(new repository.PrismaCashOutPaymentUow(database.prisma)));
  return reviewServicePromise;
}

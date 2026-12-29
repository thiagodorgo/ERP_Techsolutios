import { Router, type Request } from "express";
import { z } from "zod";

import { getAuthenticatedActor } from "../auth/middleware/authenticated-actor.middleware.js";
import { getAccountSecurityService } from "../auth/auth-runtime.js";
import { AccountSecurityError } from "../auth/services/account-security.service.js";
import {
  createPersistentRbacContextMiddleware,
  type PersistentAuthorizationResolver,
} from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";
import {
  LegacyUserReactivationRepository, reactivationApproval, type InvitationStatus,
} from "./legacy-user-reactivation.repository.js";
import { isUuid } from "./reconciliation.service.js";

type Repository = Pick<LegacyUserReactivationRepository,
  "list" | "readSheet" | "approve" | "claimInvitation" | "finishInvitation" | "readAcceptanceReport">;

type DeliverInvitation = (
  actor: NonNullable<Request["actor"]>, userId: string,
) => Promise<InvitationStatus>;

export type LegacyUserReactivationOptions = {
  readonly resolveAuthorization?: PersistentAuthorizationResolver;
  readonly resolveRepository?: () => Promise<Repository>;
  readonly deliverInvitation?: DeliverInvitation;
};

export function createLegacyUserReactivationRouter(options: LegacyUserReactivationOptions = {}) {
  const router = Router();
  const resolveRepository = options.resolveRepository ?? defaultRepository;
  const deliverInvitation = options.deliverInvitation ?? defaultInvitation;
  const readGuards = [
    tenantContextMiddleware,
    createPersistentRbacContextMiddleware({ resolveAuthorization: options.resolveAuthorization }),
    requirePermission("legacy_import:read"),
    requirePermission("legacy_import:read_holds"),
  ];
  const writeGuard = requirePermission("legacy_import:hold_resolve");

  router.get("/legacy-import/user-reactivations", ...readGuards, handleAsyncRoute(async (request, response) => {
    const actor = requireCompanyAdmin(request);
    const after = request.query.after === undefined ? undefined : parseId(request.query.after);
    response.json({ data: await (await resolveRepository()).list(actor.tenantId, after) });
  }));
  router.get("/legacy-import/user-reactivations/:reconciliationId", ...readGuards, handleAsyncRoute(async (request, response) => {
    const actor = requireCompanyAdmin(request);
    const id = parseId(request.params.reconciliationId);
    response.json({ data: await (await resolveRepository()).readSheet(actor.tenantId, id) });
  }));
  router.post("/legacy-import/user-reactivations/:reconciliationId/approve", ...readGuards, writeGuard, handleAsyncRoute(async (request, response) => {
    const actor = requireCompanyAdmin(request);
    const id = parseId(request.params.reconciliationId);
    const approval = reactivationApproval.safeParse(request.body);
    if (!approval.success) throw invalidInput();
    const repository = await resolveRepository();
    const { userId, approvalId } = await repository.approve(actor, id, approval.data);
    // A aprovação já foi gravada. Uma indisponibilidade de entrega não reverte seu resultado.
    let invitationStatus: InvitationStatus = "pending";
    try {
      invitationStatus = await sendOnce(repository, deliverInvitation, request, actor, id, approvalId, approvalId);
    } catch {
      request.log?.warn("legacy user reactivation invitation could not be scheduled");
    }
    response.json({ data: { userId, approvalId, status: "active", invitationStatus } });
  }));
  router.post("/legacy-import/user-reactivations/:reconciliationId/resend-invitation", ...readGuards, writeGuard, handleAsyncRoute(async (request, response) => {
    const actor = requireCompanyAdmin(request);
    const id = parseId(request.params.reconciliationId);
    const body = z.object({ requestId: z.string().uuid() }).strict().safeParse(request.body);
    if (!body.success) throw invalidInput();
    const repository = await resolveRepository();
    const invitationStatus = await sendOnce(repository, deliverInvitation, request, actor, id, body.data.requestId.toLowerCase());
    response.json({ data: { invitationStatus } });
  }));
  router.get("/legacy-import/user-reactivation-acceptance/:batchId", ...readGuards,
    requirePermission("legacy_import:read_reconciliation"), handleAsyncRoute(async (request, response) => {
      const actor = requireCompanyAdmin(request);
      const batchId = parseId(request.params.batchId);
      response.json({ data: await (await resolveRepository()).readAcceptanceReport(actor.tenantId, batchId) });
    }));
  return router;
}

function requireCompanyAdmin(request: Request) {
  const actor = getAuthenticatedActor(request);
  const access = request.tenantContext;
  if (!actor || !isUuid(actor.tenantId) || actor.tenantId !== access?.tenantId ||
    actor.userId !== access.userId || !access.roles.includes("tenant_admin")) {
    throw new CoreSaasError(403, "FORBIDDEN", "legacy_user_company_admin_required", "Acesso não permitido.");
  }
  return actor;
}

function parseId(value: unknown): string {
  if (typeof value !== "string" || !isUuid(value)) throw invalidInput();
  return value.toLowerCase();
}

function invalidInput() {
  return new CoreSaasError(400, "BAD_REQUEST", "legacy_user_review_invalid_input", "Confira os dados da revisão.");
}

async function defaultRepository() {
  const { prisma } = await import("../../database/prisma.js");
  return new LegacyUserReactivationRepository(prisma);
}

async function defaultInvitation(actor: NonNullable<Request["actor"]>, userId: string): Promise<InvitationStatus> {
  const service = await getAccountSecurityService();
  if (!service.isDeliveryAvailable()) return "disabled";
  try {
    await service.resendInvitation(actor.tenantId, userId, actor.userId, actor);
    return "sent";
  } catch (error) {
    if (error instanceof AccountSecurityError && error.reason === "delivery_rate_limited") return "rate_limited";
    return "failed";
  }
}

async function sendOnce(
  repository: Repository, deliver: DeliverInvitation, request: Request, actor: NonNullable<Request["actor"]>,
  id: string, requestId: string, approvalId?: string,
): Promise<InvitationStatus> {
  const claim = await repository.claimInvitation(actor, id, requestId, approvalId);
  if (!claim.claimId) return claim.status;
  let status: InvitationStatus = "failed";
  try {
    status = await deliver(actor, claim.userId);
  } catch {
    request.log?.warn("legacy user reactivation invitation delivery failed");
  }
  try {
    await repository.finishInvitation(actor.tenantId, claim.claimId, requestId, status);
  } catch {
    request.log?.warn("legacy user reactivation invitation result could not be recorded");
    return "pending";
  }
  return status;
}

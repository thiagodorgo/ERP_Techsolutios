import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import {
  toImpoundReleaseDto,
  toReleaseRequirementCheckDto,
  toReleaseViewDto,
  toReleaseTermDto,
} from "./release.dto.js";
import { CheckedItemPriceChangedError } from "./legacy-billed-period-check-item.js";
import { LegacyMixedChargeNeedsConfirmationError } from "./legacy-billed-period-check.dto.js";
import { LegacyCatalogChargeAlreadyPostedError, LegacyDaysSettledError, LegacyEvidenceChangedError } from "./legacy-billed-period-check-prisma.repository.js";
import type { LegacyBilledPeriodCheckService } from "./legacy-billed-period-check.service.js";
import type { ReleaseService } from "./release.service.js";
import { parseExpectedReleaseVersion, parseOptionalExpectedReleaseVersion, ReleaseVersionConflictError } from "./release-version.js";

export type ReleaseServiceResolver = () => Promise<ReleaseService>;
export type LegacyCheckServiceResolver = () => Promise<LegacyBilledPeriodCheckService>;

// B-LIBERACAO-VERSAO (F1) — 409 release_version_stale nas 4 rotas de gravação, montado por UM só ajudante.
// §2.8: só nomes de campo e o token da versão, nunca valor de dado pessoal.
function releaseVersionConflictResult(error: unknown): { status: number; body: { error: Record<string, unknown> } } | undefined {
  if (!(error instanceof ReleaseVersionConflictError)) return undefined;
  return {
    status: error.statusCode,
    body: {
      error: {
        code: error.code,
        reason: error.reason,
        message: error.message,
        details: {
          currentVersion: error.currentVersion,
          changedFields: error.changedFields,
        },
      },
    },
  };
}

// B-LEG-M03-CONFERENCIA-PERIODO (F2). A auditoria do registro é gravada pelo repositório, na mesma transação.
export class LegacyBilledPeriodCheckController {
  constructor(private readonly resolveService: LegacyCheckServiceResolver) {}

  async register(request: Request) {
    const service = await this.resolveService();
    try {
      const data = await service.register(requireTenantContext(request), readRouteParam(request.params.processId), request.body);
      return { status: 201, body: { data } };
    } catch (error) {
      if (error instanceof LegacyEvidenceChangedError) {
        const { code, reason, message, currentSettledAmount } = error;
        return { status: 409, body: { error: { code, reason, message, currentSettledAmount } } };
      }
      if (error instanceof LegacyMixedChargeNeedsConfirmationError) {
        return { status: error.statusCode, body: { error: error.toDto() } };
      }
      if (error instanceof LegacyCatalogChargeAlreadyPostedError) {
        return { status: error.statusCode, body: { error: { code: error.code, reason: error.reason, message: error.message, existing_charge: error.existingCharge } } };
      }
      if (error instanceof CheckedItemPriceChangedError) {
        return { status: error.statusCode, body: { error: { code: error.code, reason: error.reason, message: error.message, current_unit_price_cents: error.currentUnitPriceCents } } };
      }
      if (!(error instanceof LegacyDaysSettledError)) throw error;
      const { code, reason, message, days, nextStep } = error;
      return { status: error.statusCode, body: { error: { code, reason, message, days, next_step: nextStep } } };
    }
  }

  async review(request: Request) {
    const service = await this.resolveService();
    const { through, other_charges: otherCharges } = request.query;
    return { body: { data: await service.review(requireTenantContext(request), readRouteParam(request.params.processId), through, otherCharges) } };
  }

  async queue(request: Request) {
    const service = await this.resolveService();
    return { body: await service.queue(requireTenantContext(request), request.query) };
  }

  async batch(request: Request) {
    const service = await this.resolveService();
    const data = await service.batch(requireTenantContext(request), request.body);
    const stale = new LegacyEvidenceChangedError(undefined);
    if (data.results.length > 0 && data.results.every((item) => item.reason === stale.reason)) {
      const { code, reason, message } = stale;
      return { status: 409, body: { data, error: { code, reason, message } } };
    }
    return { body: { data } };
  }
}

export class ReleaseController {
  constructor(private readonly resolveService: ReleaseServiceResolver) {}

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const view = await service.get(actor, readRouteParam(request.params.processId));
    return { body: toReleaseViewDto(view, this.actorHasPersonalDataRead(actor), this.actorHasChargingRead(actor)) };
  }

  async getTerm(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const term = await service.getTerm(actor, readRouteParam(request.params.processId));
    return { body: { data: toReleaseTermDto(term, this.actorHasChargingRead(actor)) } };
  }

  async getLegacyBilledPeriod(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.getLegacyBilledPeriod(actor, readRouteParam(request.params.processId));
    return {
      body: {
        data: {
          applies: result.applies,
          status: result.status,
          checkedAt: result.checkedAt?.toISOString() ?? null,
          legacyBilledThrough: result.legacyBilledThrough?.toISOString().slice(0, 10) ?? null,
        },
      },
    };
  }

  async start(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const view = await service.start(actor, readRouteParam(request.params.processId), request.body ?? {});
    // §2.8: SÓ id/kind/status no audit (NUNCA recipient_name/document/authority_reference).
    await recordRequestAuditBestEffort(request, {
      action: "release.started",
      resourceType: "impound_release",
      resourceId: view.release.id,
      outcome: "success",
      severity: "info",
      metadata: { kind: view.release.kind, status: view.release.status },
    });
    return { status: 201, body: toReleaseViewDto(view, this.actorHasPersonalDataRead(actor), this.actorHasChargingRead(actor)) };
  }

  async setRecipient(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    try {
      const release = await service.setRecipient(
        actor,
        readRouteParam(request.params.processId),
        request.body ?? {},
        parseExpectedReleaseVersion(request.body ?? {}),
      );
      await recordRequestAuditBestEffort(request, {
        action: "release.recipient_set",
        resourceType: "impound_release",
        resourceId: release.id,
        outcome: "success",
        severity: "info",
        metadata: { status: release.status },
      });
      return { body: { data: toImpoundReleaseDto(release, this.actorHasPersonalDataRead(actor), this.actorHasChargingRead(actor)) } };
    } catch (error) {
      const conflict = releaseVersionConflictResult(error);
      if (conflict) return conflict;
      throw error;
    }
  }

  // POST …/release/transport — B-LEG-M01-06a. §2.8: SÓ id/status no audit — a placa do
  // transportador NUNCA entra em metadados de auditoria.
  async setTransport(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    try {
      const { release, carrierCheck } = await service.setTransport(
        actor,
        readRouteParam(request.params.processId),
        request.body ?? {},
        parseExpectedReleaseVersion(request.body ?? {}),
      );
      await recordRequestAuditBestEffort(request, {
        action: "release.transport_set",
        resourceType: "impound_release",
        resourceId: release.id,
        outcome: "success",
        severity: "info",
        metadata: { status: release.status },
      });
      return { body: { data: { ...toImpoundReleaseDto(release, this.actorHasPersonalDataRead(actor), this.actorHasChargingRead(actor)), carrierCheck } } };
    } catch (error) {
      const conflict = releaseVersionConflictResult(error);
      if (conflict) return conflict;
      throw error;
    }
  }

  // GET …/release/carrier-check — B-LEG-M01-06a. Leitura: SEM auditoria — a placa consultada nunca
  // entra em log (§2.8).
  async carrierCheck(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const view = await service.carrierCheck(actor, readRouteParam(request.params.processId), request.query as Record<string, unknown>);
    return { body: { data: view } };
  }

  async setRequirement(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const check = await service.setRequirement(actor, readRouteParam(request.params.processId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "release.requirement_checked",
      resourceType: "release_requirement_check",
      resourceId: check.id,
      outcome: "success",
      severity: "info",
      metadata: { code: check.code, satisfied: check.satisfied },
    });
    return { body: { data: toReleaseRequirementCheckDto(check) } };
  }

  async approve(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const release = await service.approve(actor, readRouteParam(request.params.processId), request.body ?? {});
    // §2.8: só id/status e a marca de mesma pessoa (NUNCA número, nota, motivo nem nome do arquivo).
    await recordRequestAuditBestEffort(request, {
      action: "release.authority_approved",
      resourceType: "impound_release",
      resourceId: release.id,
      outcome: "success",
      severity: "info",
      metadata: {
        status: release.status,
        ...(release.authoritySamePersonReason && release.authorityApprovedBy === actor.userId ? { samePerson: true } : {}),
      },
    });
    return { body: { data: toImpoundReleaseDto(release, this.actorHasPersonalDataRead(actor), this.actorHasChargingRead(actor)) } };
  }

  async revert(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const view = await service.revert(actor, readRouteParam(request.params.processId), request.body ?? {});
    // §2.8: só id/status no audit — revogação é ATO JURÍDICO, motivo/referência nunca vazam para log.
    await recordRequestAuditBestEffort(request, {
      action: "release.authority_revoked",
      resourceType: "impound_release",
      resourceId: view.release.id,
      outcome: "success",
      severity: "info",
      metadata: {
        status: view.release.status,
        ...(view.returnProcessId ? { returnProcessId: view.returnProcessId } : {}),
      },
    });
    return { body: toReleaseViewDto(view, this.actorHasPersonalDataRead(actor), this.actorHasChargingRead(actor)) };
  }

  async undoApproval(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.undoApproval(actor, readRouteParam(request.params.processId), request.body ?? {});
    // §2.8: só id, situação e se foi o próprio ato. Motivo, número e nome ficam na história; o reenvio não repete.
    if (!result.replayed) {
      await recordRequestAuditBestEffort(request, {
        action: "release.internal_approval_undone",
        resourceType: "impound_release",
        resourceId: result.view.release.id,
        outcome: "success",
        severity: "critical",
        metadata: { status: result.view.release.status, ownAct: result.ownAct },
      });
    }
    return { body: toReleaseViewDto(result.view, this.actorHasPersonalDataRead(actor), this.actorHasChargingRead(actor)) };
  }

  async consume(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    try {
      const view = await service.consume(actor, readRouteParam(request.params.processId), parseExpectedReleaseVersion(request.body ?? {}));
      await recordRequestAuditBestEffort(request, {
        action: "release.consumed",
        resourceType: "impound_release",
        resourceId: view.release.id,
        outcome: "success",
        severity: "info",
        metadata: { status: view.release.status },
      });
      return { body: toReleaseViewDto(view, this.actorHasPersonalDataRead(actor), this.actorHasChargingRead(actor)) };
    } catch (error) {
      const conflict = releaseVersionConflictResult(error);
      if (conflict) return conflict;
      throw error;
    }
  }

  // Ω5P PR-10b — SAÍDA p/ reparo (art. 271 §2º). 1ª chamada (sem dossiê ativo) MONTA (201); 2ª (dossiê pronto)
  // dispara a SAÍDA (200). §2.8: só id/kind/status + transitioned no audit (NUNCA recipient/authority_reference).
  async startForRepair(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    try {
      const result = await service.startForRepair(
        actor,
        readRouteParam(request.params.processId),
        request.body ?? {},
        parseOptionalExpectedReleaseVersion(request.body ?? {}),
        { versionRequired: true },
      );
      await recordRequestAuditBestEffort(request, {
        action: result.transitioned ? "release.for_repair_started" : "release.for_repair_setup",
        resourceType: "impound_release",
        resourceId: result.view.release.id,
        outcome: "success",
        severity: "info",
        metadata: { kind: result.view.release.kind, status: result.view.release.status, transitioned: result.transitioned },
      });
      return { status: result.transitioned ? 200 : 201, body: toReleaseViewDto(result.view, this.actorHasPersonalDataRead(actor), this.actorHasChargingRead(actor)) };
    } catch (error) {
      const conflict = releaseVersionConflictResult(error);
      if (conflict) return conflict;
      throw error;
    }
  }

  // Ω5P PR-10b — RETORNO do reparo (RELEASED_FOR_REPAIR→ACTIVE_CUSTODY). §2.8: só id/kind/status.
  async returnFromRepair(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const view = await service.returnFromRepair(actor, readRouteParam(request.params.processId));
    await recordRequestAuditBestEffort(request, {
      action: "release.for_repair_returned",
      resourceType: "impound_release",
      resourceId: view.release.id,
      outcome: "success",
      severity: "info",
      metadata: { kind: view.release.kind, status: view.release.status },
    });
    return { body: toReleaseViewDto(view, this.actorHasPersonalDataRead(actor), this.actorHasChargingRead(actor)) };
  }

  private actorHasPersonalDataRead(actor: { permissions: readonly string[] }): boolean {
    return actor.permissions.includes("parties:read_personal");
  }

  private actorHasChargingRead(actor: { permissions: readonly string[] }): boolean {
    return actor.permissions.includes("charging:read");
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}

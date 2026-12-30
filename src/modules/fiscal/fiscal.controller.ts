import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { toFiscalConfigurationDto, toIssuerSettingDto, toServiceDto, toTaxRuleDto } from "./fiscal.dto.js";
import type { FiscalService } from "./fiscal.service.js";

export type FiscalServiceResolver = () => Promise<FiscalService>;

export class FiscalController {
  constructor(private readonly resolveService: FiscalServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.context(request);
    const [configuration, municipal] = await Promise.all([
      service.listConfigurationForActor(actor), service.municipalConfigurationForActor(actor),
    ]);
    return { data: {
      ...toFiscalConfigurationDto(configuration),
      ...(municipal && { municipalConfiguration: {
        configurableYards: municipal.configurableYards,
        classifications: municipal.classifications.map(({ item, ...capabilities }) => ({ ...toServiceDto(item), ...capabilities })),
      } }),
    } };
  }

  async initializeCteSequence(request: Request) {
    const [service, actor] = await this.context(request);
    const sequence = await service.initializeCteSequence(actor, request.body ?? {});
    return { status: sequence.replayed ? 200 : 201, data: sequence };
  }

  async createService(request: Request) {
    const [service, actor] = await this.context(request);
    const created = await service.createServiceClassification(actor, request.body ?? {});
    await this.audit(request, "fiscal.service_classification.created", created.id, { status: created.status, serviceCode: created.serviceCode });
    return { status: 201, data: toServiceDto(created) };
  }

  async listChargeServiceLinks(request: Request) {
    const [service, actor] = await this.context(request);
    return { data: await service.listChargeServiceLinks(actor, String(request.params.yardId)) };
  }

  async saveChargeServiceLink(request: Request) {
    const [service, actor] = await this.context(request);
    return { data: await service.saveChargeServiceLink(actor, String(request.params.yardId), request.body ?? {}) };
  }

  async recordMunicipalEvidence(request: Request) {
    const [service, actor] = await this.context(request);
    return { data: await service.recordMunicipalEvidence(actor, String(request.params.classificationId), request.body ?? {}) };
  }

  async activateServiceClassification(request: Request) {
    const [service, actor] = await this.context(request);
    return { data: await service.activateServiceClassification(actor, String(request.params.classificationId)) };
  }

  async createTaxRule(request: Request) {
    const [service, actor] = await this.context(request);
    const created = await service.createTaxRule(actor, request.body ?? {});
    await this.audit(request, "fiscal.tax_rule.created", created.id, { status: created.status, scopeType: created.scopeType, taxLevel: created.taxLevel, taxCode: created.taxCode });
    return { status: 201, data: toTaxRuleDto(created) };
  }

  async createIssuerSetting(request: Request) {
    const [service, actor] = await this.context(request);
    const created = await service.createIssuerSetting(actor, request.body ?? {});
    await this.audit(request, "fiscal.issuer_setting.created", created.id, { status: created.status, scopeType: created.scopeType, credentialConfigured: true });
    return { status: 201, data: toIssuerSettingDto(created) };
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
    return recordRequestAuditBestEffort(request, { action, resourceType: "fiscal_configuration", resourceId, outcome: "success", severity: "info", metadata });
  }
}

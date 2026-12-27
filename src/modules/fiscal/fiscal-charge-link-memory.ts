import { moneyToCents } from "../charging/charge.validators.js";
import { getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import { getMemoryJurisdictionRepositoryForTests } from "../jurisdiction/jurisdiction.service.js";
import { getMemoryServiceCatalogRepositoryForTests } from "../service-catalog/service-catalog.service.js";
import { createMemoryResolveTariff } from "../tariffs/tariff-resolution.js";
import { getMemoryVehicleTypeRepositoryForTests } from "../vehicle-types/vehicle-types.service.js";
import { getMemoryYardRepositoryForTests } from "../yard/yard.service.js";
import type { FiscalLink, FiscalLinkInputs, FiscalLinkSession, FiscalLinkStore, FiscalLinkYard } from "./fiscal-charge-link.js";
import { fiscalTariffContexts } from "./fiscal-charge-link-inputs.js";
import type { InMemoryFiscalRepository } from "./fiscal.repository.js";
import type { FiscalActor } from "./fiscal.types.js";

type MemoryInputs = {
  yards(tenantId: string): Promise<readonly FiscalLinkYard[]>;
  inputs(tenantId: string, yard: FiscalLinkYard): Promise<FiscalLinkInputs>;
};

export class MemoryFiscalLinkStore implements FiscalLinkStore {
  private readonly saved = new Map<string, FiscalLink[]>();
  private queue = Promise.resolve();

  constructor(private readonly fiscal: InMemoryFiscalRepository, private readonly source: MemoryInputs = memoryInputs) {}

  run<T>(actor: FiscalActor, operation: (session: FiscalLinkSession) => Promise<T>): Promise<T> {
    const result = this.queue.then(() => this.runSession(actor, operation));
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private runSession<T>(actor: FiscalActor, operation: (session: FiscalLinkSession) => Promise<T>) {
    const tenantId = actor.tenantId;
    const listYards = () => this.source.yards(tenantId);
    const classifications = async () => (await this.fiscal.list(tenantId)).serviceClassifications;
    const links = (yardId: string) => this.saved.get(JSON.stringify([tenantId, yardId])) ?? [];
    return operation({
      yards: listYards,
      yard: async (id) => (await listYards()).find((row) => row.id === id),
      inputs: (yard) => this.source.inputs(tenantId, yard),
      links: async (yardId) => links(yardId),
      link: async (yardId, key) => links(yardId).find((link) => link.kind === key.kind && link.serviceCatalogId === key.serviceCatalogId),
      hasCatalogItem: async (id) => !!await getMemoryServiceCatalogRepositoryForTests().findById(tenantId, id),
      classifications,
      classification: async (id) => (await classifications()).find((row) => row.id === id),
      saveLink: async (yardId, key, classificationId) => {
        const yardKey = JSON.stringify([tenantId, yardId]);
        const links = (this.saved.get(yardKey) ?? []).filter((row) => row.kind !== key.kind || row.serviceCatalogId !== key.serviceCatalogId);
        if (classificationId) links.push({ ...key, classificationId });
        this.fiscal.recordLinkAudit(actor, "fiscal.charge_service_link.saved", yardId, {
          ...key, classificationId,
          previousClassificationId: this.saved.get(yardKey)?.find((row) => row.kind === key.kind && row.serviceCatalogId === key.serviceCatalogId)?.classificationId ?? null,
        });
        this.saved.set(yardKey, links);
      },
      changeClassification: async (id, change) => this.fiscal.changeMunicipalClassification(actor, id, change),
    });
  }

  reset() { this.saved.clear(); }
}

async function readAll<T>(read: (page: { limit: number; offset: number }) => Promise<{ items: readonly T[]; total: number }>) {
  const rows: T[] = [];
  for (;;) {
    const page = await read({ limit: 100, offset: rows.length });
    rows.push(...page.items);
    if (rows.length >= page.total || page.items.length === 0) return rows;
  }
}

const memoryInputs: MemoryInputs = {
  async yards(tenantId) {
    const rows = await readAll((page) => getMemoryYardRepositoryForTests().listYards({ tenantId, ...page }));
    return rows.map((row) => ({ id: row.id, name: row.name, branchId: row.branchId ?? null, cityIbgeCode: row.cityIbgeCode ?? null, active: row.active }));
  },
  async inputs(tenantId, yard) {
    const [items, profiles, vehicleTypes, processes] = await Promise.all([
      readAll((page) => getMemoryServiceCatalogRepositoryForTests().list({ tenantId, ...page })),
      readAll((page) => getMemoryJurisdictionRepositoryForTests().listProfiles({ tenantId, active: true, ...page })),
      readAll((page) => getMemoryVehicleTypeRepositoryForTests().list({ tenantId, isActive: true, ...page })),
      readAll((page) => getMemoryImpoundRepositoryForTests().listProcesses({ tenantId, yardId: yard.id, ...page })),
    ]);
    const { getMemoryChargeRepositoryForTests } = await import("../charging/charge.service.js");
    const charges = getMemoryChargeRepositoryForTests();
    const ledgers = await Promise.all(processes.filter((process) => process.status === "RELEASED")
      .map((process) => charges.listCharges({ tenantId, processId: process.id })));
    const activeProfileIds = new Set(profiles.map((profile) => profile.id));
    const activeRegimes = processes.filter((process) => activeProfileIds.has(process.profileId)).flatMap((process) => process.regime ? [process.regime] : []);
    return {
      items: items.map((row) => ({ id: row.id, name: row.name, active: row.isActive && row.status === "active" })),
      contexts: fiscalTariffContexts(yard, [...profiles, ...activeRegimes], vehicleTypes.map((row) => row.category)),
      historical: ledgers.flat().filter((row) => row.settledAt && moneyToCents(row.totalAmount) > 0)
        .map((row) => ({ kind: row.kind, serviceCatalogId: row.serviceCatalogId ?? null, tariffId: row.tariffId ?? null, billingMode: row.billingMode ?? null })),
      resolveTariff: createMemoryResolveTariff(),
    };
  },
};

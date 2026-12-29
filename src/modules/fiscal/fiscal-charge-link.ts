import { CHARGE_KINDS, type ChargeKind } from "../charging/charge.types.js";
import { canWriteBranchResource } from "../core-saas/access-scope/branch-resource-scope.js";
import { canAccessScopedResource, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { todayBusinessDate } from "../subscription-billing/economic-groups/membership.rules.js";
import { resolveDailyTariff, type ResolveTariffInput, type TariffResolver } from "../tariffs/tariff-resolution.js";
import { toServiceDto } from "./fiscal.dto.js";
import { FiscalError, type FiscalActor, type FiscalServiceClassification } from "./fiscal.types.js";
import { isIsoCalendarDate } from "./fiscal.validators.js";

export type ChargeFiscalKey = { kind: ChargeKind; serviceCatalogId: string | null };
export type FiscalLinkYard = { id: string; name: string; branchId: string | null; cityIbgeCode: string | null; active: boolean };
export type FiscalLink = ChargeFiscalKey & { classificationId: string };
export type FiscalLinkItem = { id: string; name: string; active: boolean };
export type TariffContext = Omit<ResolveTariffInput, "tenantId" | "serviceCatalogId" | "date" | "customerId"> & {
  dailyServiceCatalogId?: string;
};
export type HistoricalCharge = ChargeFiscalKey & { billingMode: string | null; tariffId: string | null };
export type FiscalLinkInputs = {
  items: readonly FiscalLinkItem[];
  contexts: readonly TariffContext[];
  historical: readonly HistoricalCharge[];
  resolveTariff: TariffResolver;
};
export type MunicipalEvidence = { serviceMunicipalityCode: string; municipalSourceRef: string; municipalServiceCode: string };
export type ClassificationChange = MunicipalEvidence | { approvedAt: Date };

export interface FiscalLinkSession {
  yards(): Promise<readonly FiscalLinkYard[]>;
  yard(id: string, lock?: boolean): Promise<FiscalLinkYard | undefined>;
  inputs(yard: FiscalLinkYard): Promise<FiscalLinkInputs>;
  link(yardId: string, key: ChargeFiscalKey, lock?: boolean): Promise<FiscalLink | undefined>;
  hasCatalogItem(id: string): Promise<boolean>;
  links(yardId: string): Promise<readonly FiscalLink[]>;
  classifications(): Promise<readonly FiscalServiceClassification[]>;
  classification(id: string, lock?: boolean): Promise<FiscalServiceClassification | undefined>;
  saveLink(yardId: string, key: ChargeFiscalKey, classificationId: string | null): Promise<void>;
  changeClassification(id: string, change: ClassificationChange): Promise<FiscalServiceClassification>;
}

export interface FiscalLinkStore {
  run<T>(actor: FiscalActor, operation: (session: FiscalLinkSession) => Promise<T>): Promise<T>;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ibge = /^[0-9]{7}$/;
const manualKinds = ["ADDITIONAL", "ADJUSTMENT"] as const;
const itemKinds = ["REMOVAL", "DAILY", "ADDITIONAL"] as const;
const ordinaryModes = ["UNIT", "DISTANCE", "HOURLY", "AMOUNT"];

export function canWriteFiscalClassification(scope: EffectiveUserAccessScope, branchId: string | null) {
  return branchId === null ? scope.organizationWide : canWriteBranchResource(scope, branchId);
}

function matchesYardBranch(classification: FiscalServiceClassification, yard: FiscalLinkYard) {
  return (classification.allBranches === true && classification.branchId == null)
    || (classification.allBranches === false && yard.branchId !== null && classification.branchId === yard.branchId);
}

function validWindow(classification: FiscalServiceClassification): classification is FiscalServiceClassification & { effectiveFrom: string } {
  const { effectiveFrom, effectiveTo } = classification;
  return !!effectiveFrom && isIsoCalendarDate(effectiveFrom)
    && (effectiveTo == null || (isIsoCalendarDate(effectiveTo) && effectiveTo > effectiveFrom));
}

function hasMunicipalEvidence(classification: FiscalServiceClassification) {
  return !!classification.serviceMunicipalityCode && ibge.test(classification.serviceMunicipalityCode)
    && validSourceRef(classification.municipalSourceRef ?? "") && !!classification.municipalServiceCode?.trim();
}

function billingModeMatches(kind: ChargeKind, billingMode: string | null | undefined) {
  return kind === "DAILY" ? billingMode === "DAILY" : !!billingMode && ordinaryModes.includes(billingMode);
}

export function isHistoricalFiscalCharge(charge: HistoricalCharge): boolean {
  if (charge.serviceCatalogId === null) {
    return manualKinds.some((kind) => kind === charge.kind) && charge.tariffId === null && charge.billingMode === null;
  }
  return itemKinds.some((kind) => kind === charge.kind) && !!charge.tariffId && billingModeMatches(charge.kind, charge.billingMode);
}

function sameKey(a: ChargeFiscalKey, b: ChargeFiscalKey) {
  return a.kind === b.kind && a.serviceCatalogId === b.serviceCatalogId;
}

export function resolveChargeFiscalEligibility(
  yard: FiscalLinkYard,
  key: ChargeFiscalKey,
  context: { billableKeys: readonly ChargeFiscalKey[]; classification?: FiscalServiceClassification },
  businessDate: string,
) {
  const { classification } = context;
  if (!context.billableKeys.some((candidate) => sameKey(candidate, key))) return "charge_item_not_billable";
  if (!yard.cityIbgeCode || !ibge.test(yard.cityIbgeCode)) return "yard_municipality_required";
  if (!classification) return "classification_required";
  if (!matchesYardBranch(classification, yard)) return "classification_outside_yard_branch";
  if (classification.isCte) return "classification_cte";
  if (classification.status !== "ACTIVE") return "classification_not_active";
  if (!validWindow(classification) || classification.effectiveFrom > businessDate
    || (classification.effectiveTo && classification.effectiveTo <= businessDate)) return "classification_not_effective";
  if (!hasMunicipalEvidence(classification)) return "classification_evidence_required";
  if (!(classification.serviceMunicipalityCode === yard.cityIbgeCode)) return "classification_municipality_mismatch";
  return null;
}

// B-LEG-M07-03 03a · P-03-7 (decisoes-dono.md:1391): o VÍNCULO genérico por pátio aceita uma
// classificação CT-e self-aprovada, separado da aptidão de EMITIR NFS-e. A emissão continua
// recusando isCte (resolveChargeFiscalEligibility acima), para não abrir a NFS-e ao transporte
// fora do trajeto intramunicipal. Reusa as validações canônicas de chave faturável, filial e
// vigência; a evidência municipal permanece requisito só da NFS-e.
function resolveChargeLinkEligibility(
  yard: FiscalLinkYard,
  key: ChargeFiscalKey,
  context: { billableKeys: readonly ChargeFiscalKey[]; classification?: FiscalServiceClassification },
  businessDate: string,
) {
  const { classification } = context;
  if (!classification) return "classification_required";
  if (!context.billableKeys.some((candidate) => sameKey(candidate, key))) return "charge_item_not_billable";
  if (!matchesYardBranch(classification, yard)) return "classification_outside_yard_branch";
  if (classification.isCte) {
    if (classification.status !== "ACTIVE" || !classification.approvedBy || !classification.approvedAt) {
      return "classification_cte_not_approved";
    }
    if (!validWindow(classification) || classification.effectiveFrom > businessDate
      || (classification.effectiveTo && classification.effectiveTo <= businessDate)) return "classification_not_effective";
    return null;
  }
  return resolveChargeFiscalEligibility(yard, key, context, businessDate);
}

export async function resolveBillableFiscalKeys(
  tenantId: string, yard: FiscalLinkYard, inputs: FiscalLinkInputs, date: Date,
  requested?: ChargeFiscalKey,
): Promise<ChargeFiscalKey[]> {
  const candidates: ChargeFiscalKey[] = requested ? [requested] : [
    ...manualKinds.map((kind) => ({ kind, serviceCatalogId: null })),
    ...inputs.items.flatMap((item) => itemKinds.map((kind) => ({ kind, serviceCatalogId: item.id }))),
  ];
  const billable: ChargeFiscalKey[] = [];
  const itemsById = new Map(inputs.items.map((item) => [item.id, item]));
  for (const key of candidates) {
    if (key.serviceCatalogId === null) {
      if (yard.active && manualKinds.some((kind) => kind === key.kind)
        || inputs.historical.some((charge) => sameKey(charge, key) && isHistoricalFiscalCharge(charge))) {
        billable.push(key);
      }
      continue;
    }
    const item = itemsById.get(key.serviceCatalogId);
    if (!item || !itemKinds.some((kind) => kind === key.kind)) continue;
    if (inputs.historical.some((charge) => sameKey(charge, key) && isHistoricalFiscalCharge(charge))) {
      billable.push(key);
      continue;
    }
    if (!yard.active || !item.active) continue;
    for (const { dailyServiceCatalogId, ...context } of inputs.contexts) {
      if (key.kind === "DAILY" && dailyServiceCatalogId !== item.id) continue;
      const tariff = key.kind === "DAILY"
        ? await resolveDailyTariff(inputs.resolveTariff, { ...context, tenantId, dailyServiceCatalogId: item.id, date })
        : await inputs.resolveTariff({ ...context, tenantId, serviceCatalogId: item.id, date });
      if (billingModeMatches(key.kind, tariff?.billingMode)) {
        billable.push(key);
        break;
      }
    }
  }
  return billable;
}

export function canWriteMunicipalEvidence(classification: FiscalServiceClassification) {
  return !classification.isCte && (
    classification.status === "DRAFT" || (
      classification.status === "ACTIVE" && !!classification.municipalServiceCode?.trim()
      && !classification.serviceMunicipalityCode && !classification.municipalSourceRef
    )
  );
}

export function canActivateMunicipalClassification(classification: FiscalServiceClassification, day: string) {
  return classification.status === "DRAFT" && !classification.isCte && hasMunicipalEvidence(classification)
    && validWindow(classification) && (!classification.effectiveTo || classification.effectiveTo > day)
    && (classification.branchId ? classification.allBranches === false : classification.allBranches === true);
}

export class FiscalChargeLinkService {
  constructor(private readonly store: FiscalLinkStore, private readonly clock: () => Date) {}

  configurableYards(actor: FiscalActor, scope: EffectiveUserAccessScope) {
    return this.store.run(actor, async (session) => (await session.yards())
      .filter((yard) => canAccessScopedResource(scope, { yardId: yard.id })));
  }

  list(actor: FiscalActor, scope: EffectiveUserAccessScope, yardId: string) {
    return this.store.run(actor, async (session) => {
      const yard = await this.authorizedYard(session, scope, yardId);
      const [inputs, links, classifications, yards] = await Promise.all([
        session.inputs(yard), session.links(yard.id), session.classifications(), session.yards(),
      ]);
      const now = this.clock();
      const day = todayBusinessDate(now);
      const billableKeys = await resolveBillableFiscalKeys(actor.tenantId, yard, inputs, now);
      const byId = new Map(classifications.map((row) => [row.id, row]));
      const keys: ChargeFiscalKey[] = [...billableKeys, ...links.filter((link) => !billableKeys.some((key) => sameKey(link, key)))];
      return {
        yard,
        configurableYards: yards.filter((candidate) => canAccessScopedResource(scope, { yardId: candidate.id })),
        entries: keys.map(({ kind, serviceCatalogId }) => {
          const key = { kind, serviceCatalogId };
          const classificationId = links.find((link) => sameKey(link, key))?.classificationId ?? null;
          const classification = classificationId ? byId.get(classificationId) : undefined;
          const canUseItem = billableKeys.some((candidate) => sameKey(candidate, key));
          const context = { billableKeys: canUseItem ? [key] : [] };
          const options = classifications.filter((row) => resolveChargeFiscalEligibility(yard, key, { ...context, classification: row }, day) === null)
            .map(toServiceDto);
          const reason = resolveChargeLinkEligibility(yard, key, { ...context, classification }, day);
          return {
            ...key,
            serviceCatalogName: inputs.items.find((item) => item.id === serviceCatalogId)?.name ?? null,
            classificationId, options, reason,
            status: classificationId ? (reason ? "invalidated" : "linked") : "unlinked",
          };
        }),
      };
    });
  }

  save(actor: FiscalActor, scope: EffectiveUserAccessScope, yardId: string, body: Record<string, unknown>) {
    return this.store.run(actor, async (session) => {
      const yard = await this.authorizedYard(session, scope, yardId, true);
      const key = parseKey(body);
      const classificationId = nullableId(body.classificationId);
      const inputs = await session.inputs(yard);
      if (key.serviceCatalogId && !inputs.items.some((item) => item.id === key.serviceCatalogId)) throw notFound();
      const classification = classificationId
        ? await this.scopedClassification(session, classificationId, (row) => matchesYardBranch(row, yard))
        : undefined;
      const now = this.clock();
      const billableKeys = await resolveBillableFiscalKeys(actor.tenantId, yard, inputs, now, key);
      if (!classificationId) {
        const stored = (await session.links(yard.id)).some((link) => sameKey(link, key));
        if (!stored && !billableKeys.length) throw invalid("charge_item_not_billable");
      } else {
        const reason = resolveChargeLinkEligibility(yard, key, { billableKeys, classification }, todayBusinessDate(now));
        if (reason) throw invalid(reason);
      }
      await session.saveLink(yard.id, key, classificationId);
      return { ...key, classificationId, status: classificationId ? "linked" : "unlinked" };
    });
  }

  evidence(actor: FiscalActor, scope: EffectiveUserAccessScope, id: string, body: Record<string, unknown>) {
    return this.store.run(actor, async (session) => {
      const row = await this.writableClassification(session, scope, id);
      const evidence = parseEvidence(body);
      if (!canWriteMunicipalEvidence(row)) throw invalid("classification_evidence_not_editable");
      if (row.status === "ACTIVE" && evidence.municipalServiceCode !== row.municipalServiceCode) {
        throw invalid("legacy_municipal_code_mismatch");
      }
      return toServiceDto(await session.changeClassification(row.id, evidence));
    });
  }

  activate(actor: FiscalActor, scope: EffectiveUserAccessScope, id: string) {
    return this.store.run(actor, async (session) => {
      const row = await this.writableClassification(session, scope, id);
      const approvedAt = this.clock();
      if (!canActivateMunicipalClassification(row, todayBusinessDate(approvedAt))) throw invalid("classification_not_publishable");
      if ((await session.classifications()).some((other) => other.id !== row.id && other.serviceCode === row.serviceCode && other.status !== "RETIRED")) {
        throw new FiscalError(409, "FISCAL_CONFIGURATION_AMBIGUOUS", "fiscal_service_code_exists", "A non-retired service classification already uses this code.");
      }
      return toServiceDto(await session.changeClassification(row.id, { approvedAt }));
    });
  }

  private async authorizedYard(session: FiscalLinkSession, scope: EffectiveUserAccessScope, id: string, lock = false) {
    if (!uuid.test(id) || !canAccessScopedResource(scope, { yardId: id.toLowerCase() })) throw notFound();
    const yard = await session.yard(id.toLowerCase(), lock);
    if (!yard) throw notFound();
    return yard;
  }

  private async writableClassification(session: FiscalLinkSession, scope: EffectiveUserAccessScope, id: string) {
    if (!uuid.test(id)) throw notFound();
    return this.scopedClassification(session, id.toLowerCase(), (row) => canWriteFiscalClassification(scope, row.branchId ?? null));
  }

  private async scopedClassification(session: FiscalLinkSession, id: string, allowed: (row: FiscalServiceClassification) => boolean) {
    const visible = await session.classification(id);
    if (!visible || !allowed(visible)) throw notFound();
    const locked = await session.classification(id, true);
    if (!locked || !allowed(locked)) throw notFound();
    return locked;
  }
}

function parseKey(body: Record<string, unknown>): ChargeFiscalKey {
  const kind = CHARGE_KINDS.find((candidate) => candidate === body.kind);
  const serviceCatalogId = nullableId(body.serviceCatalogId);
  if (!kind || !(serviceCatalogId === null ? manualKinds.some((k) => k === kind) : itemKinds.some((k) => k === kind))) {
    throw new FiscalError(400, "INVALID_FISCAL_CHARGE_KEY", "invalid_charge_service_key", "Invalid charge service key.");
  }
  return { kind, serviceCatalogId };
}

function nullableId(value: unknown) {
  if (value === null) return null;
  if (typeof value === "string" && uuid.test(value)) return value.toLowerCase();
  throw new FiscalError(400, "INVALID_FISCAL_IDENTIFIER", "invalid_uuid", "A UUID or an explicit null is required.");
}

function parseEvidence(body: Record<string, unknown>): MunicipalEvidence {
  const serviceMunicipalityCode = typeof body.serviceMunicipalityCode === "string" ? body.serviceMunicipalityCode.trim() : "";
  const municipalServiceCode = typeof body.municipalServiceCode === "string" ? body.municipalServiceCode.trim() : "";
  const municipalSourceRef = typeof body.municipalSourceRef === "string" ? body.municipalSourceRef.trim() : "";
  if (!ibge.test(serviceMunicipalityCode) || !municipalServiceCode || municipalServiceCode.length > 80
    || !validSourceRef(municipalSourceRef)) {
    throw new FiscalError(400, "INVALID_MUNICIPAL_EVIDENCE", "invalid_municipal_evidence", "Provide the IBGE code, official service code and versioned public HTTPS reference.");
  }
  return { serviceMunicipalityCode, municipalServiceCode, municipalSourceRef };
}

function validSourceRef(value: string) {
  if (!value || value.length > 2048 || !URL.canParse(value)) return false;
  const source = new URL(value);
  return source.protocol === "https:" && !source.username && !source.password;
}

function notFound() {
  return new FiscalError(404, "NOT_FOUND", "not_found", "Fiscal configuration resource was not found.");
}

function invalid(reason: string) {
  return new FiscalError(422, "FISCAL_CONFIGURATION_PENDING", reason, "The fiscal configuration is not eligible for this operation.");
}

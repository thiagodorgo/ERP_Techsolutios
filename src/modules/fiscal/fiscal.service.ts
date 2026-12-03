import { env } from "../../config/env.js";
import { PrismaGroupManagerMarksReader } from "../group-panel/group-panel.prisma.js";
import { FiscalError, type FiscalActor, type FiscalTaxRule } from "./fiscal.types.js";
import { InMemoryFiscalRepository, type FiscalRepository } from "./fiscal.repository.js";
import { RlsPrismaFiscalRepository } from "./fiscal-prisma.repository.js";
import { parseIssuerSetting, parseServiceClassification, parseTaxRule } from "./fiscal.validators.js";

type Raw = Record<string, unknown>;

export interface FiscalGroupAuthorizer {
  assertManager(actor: FiscalActor, groupId: string): Promise<void>;
}

export class DenyFiscalGroupAuthorizer implements FiscalGroupAuthorizer {
  async assertManager(): Promise<void> {
    throw new FiscalError(403, "FORBIDDEN", "not_group_manager", "Only the economic group manager may change group fiscal configuration.");
  }
}

export class FiscalService {
  constructor(
    private readonly repository: FiscalRepository,
    private readonly groupAuthorizer: FiscalGroupAuthorizer = new DenyFiscalGroupAuthorizer(),
  ) {}

  list(actor: FiscalActor) {
    return this.repository.list(actor.tenantId);
  }

  createServiceClassification(actor: FiscalActor, body: Raw) {
    return this.repository.createServiceClassification({
      tenantId: actor.tenantId,
      createdBy: actor.userId,
      ...parseServiceClassification(body),
    });
  }

  async createTaxRule(actor: FiscalActor, body: Raw) {
    const parsed = parseTaxRule(body);
    if (parsed.scopeType === "GROUP") await this.groupAuthorizer.assertManager(actor, parsed.economicGroupId!);
    return this.repository.createTaxRule({ tenantId: actor.tenantId, createdBy: actor.userId, ...parsed });
  }

  async createIssuerSetting(actor: FiscalActor, body: Raw) {
    const parsed = parseIssuerSetting(body);
    if (parsed.scopeType === "GROUP") await this.groupAuthorizer.assertManager(actor, parsed.economicGroupId!);
    return this.repository.createIssuerSetting({ tenantId: actor.tenantId, createdBy: actor.userId, ...parsed });
  }
}

// Dinheiro em centavos + percentual decimal convertido para milionésimos: nenhum float participa.
export function calculateIssCents(
  baseAmountCents: bigint,
  rule: Pick<FiscalTaxRule, "status" | "approvedBy" | "approvedAt" | "regime" | "ratePercent" | "effectiveFrom" | "effectiveTo">,
  businessDate: string,
): bigint {
  if (baseAmountCents < 0n) throw new FiscalError(400, "INVALID_FISCAL_AMOUNT", "negative_amount", "Amount must not be negative.");
  if (rule.status !== "ACTIVE" || !rule.approvedBy || !rule.approvedAt) {
    throw new FiscalError(422, "FISCAL_RULE_PENDING", "approved_rule_required", "An approved fiscal rule is required.");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate) || (rule.effectiveFrom && rule.effectiveFrom > businessDate) || (rule.effectiveTo && rule.effectiveTo <= businessDate)) {
    throw new FiscalError(422, "FISCAL_RULE_PENDING", "effective_rule_required", "An effective fiscal rule is required.");
  }
  if (rule.regime === "3") return 0n;
  const rateMillionths = decimalToMillionths(rule.ratePercent);
  const denominator = 100_000_000n;
  return (baseAmountCents * rateMillionths + denominator / 2n) / denominator;
}

function decimalToMillionths(value: string): bigint {
  if (!/^(?:100(?:\.0{1,6})?|\d{1,2}(?:\.\d{1,6})?)$/.test(value)) {
    throw new FiscalError(400, "INVALID_FISCAL_RATE", "invalid_rate", "Fiscal rate is invalid.");
  }
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
}

const memoryRepository = new InMemoryFiscalRepository();
let prismaService: Promise<FiscalService> | undefined;

export function createMemoryFiscalService(): FiscalService { return new FiscalService(memoryRepository); }
export function getMemoryFiscalRepositoryForTests(): InMemoryFiscalRepository { return memoryRepository; }
export function resetFiscalRuntimeForTests(): void { memoryRepository.reset(); prismaService = undefined; }
export async function createDefaultFiscalService(): Promise<FiscalService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return createMemoryFiscalService();
  prismaService ??= import("../../database/prisma.js").then(({ prisma }) => {
    const marks = new PrismaGroupManagerMarksReader(prisma);
    const authorizer: FiscalGroupAuthorizer = {
      async assertManager(actor, groupId) {
        if (!actor.email || actor.authType === undefined || actor.authType === "legacy_headers") {
          return new DenyFiscalGroupAuthorizer().assertManager();
        }
        // O ator já veio do middleware; a checagem acima apenas estreita o tipo
        // para a porta do painel, sem reconstruir (e portanto sem forjar) o JWT.
        const managerMarks = await marks.listMarksForActor(actor as import("../auth/types/auth.types.js").AuthenticatedActor);
        if (!managerMarks.some((mark) => mark.groupId === groupId && mark.revokedAt === null)) {
          return new DenyFiscalGroupAuthorizer().assertManager();
        }
      },
    };
    return new FiscalService(new RlsPrismaFiscalRepository(prisma), authorizer);
  });
  return prismaService;
}

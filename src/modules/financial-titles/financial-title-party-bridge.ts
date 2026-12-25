import { env } from "../../config/env.js";
import type { CustomerRepository } from "../customers/customer.repository.js";
import type { SupplierRepository } from "../suppliers/supplier.repository.js";
import {
  assertSupplierDocumentAndContact,
  createSupplierInUnit,
  findVisibleSupplierById,
  findVisibleSuppliersByDocument,
  supplierScopeAlwaysRequired,
} from "../suppliers/supplier.service.js";
import { SupplierError } from "../suppliers/supplier.types.js";
import {
  FinancialTitleError,
  type PartyBridgeResult,
  type QuickPartyPayload,
  type QuickPartyType,
} from "./financial-title.types.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M04-01 — PONTE DETERMINÍSTICA pessoa→título (financeiro-004: "cadastrar cliente/fornecedor e
// histórico sem sair da conta"). Duas garantias, ambas no BACKEND (autoridade):
//   · VÍNCULO (party_id informado): a pessoa tem de existir no tenant como o party_type declarado.
//     Cross-tenant/inexistente → 400 invalid_party_reference (party_type=other segue polimórfico, sem alvo).
//   · CADASTRO RÁPIDO (payload `party`, sem party_id): reuso DETERMINÍSTICO por documento EXATO no tenant
//     (customer é unique por documento; supplier pode ter >1 → 409 ambiguous_party, NÃO funde — espera o
//     fluxo de mesclagem do M08). Sem documento (ou sem casa) → cria o cadastro no módulo alvo. O nome do
//     título é o snapshot do cadastro (party_name), nunca texto solto que diverge da pessoa.
// A permissão do cadastro rápido é a chave create do módulo alvo (customers:create/suppliers:create) —
// verificada no serviço, sem escalonamento: quem não pode criar a pessoa direto também não pode pelo atalho.
// -----------------------------------------------------------------------------------------------

export function invalidPartyReferenceError(): FinancialTitleError {
  return new FinancialTitleError(
    400,
    "FINANCIAL_TITLE_INVALID",
    "invalid_party_reference",
    "The referenced party does not exist for this organization and party type.",
  );
}

export function ambiguousPartyError(): FinancialTitleError {
  return new FinancialTitleError(
    409,
    "FINANCIAL_TITLE_CONFLICT",
    "ambiguous_party",
    "More than one supplier matches this document; resolve the duplicate before linking (merged identities are handled by the people module).",
  );
}

export function invalidQuickPartyTypeError(): FinancialTitleError {
  return new FinancialTitleError(
    400,
    "FINANCIAL_TITLE_INVALID",
    "invalid_party_type",
    "Quick party registration requires party_type customer or supplier.",
  );
}

export function quickPartyPermissionError(permission: string): FinancialTitleError {
  return new FinancialTitleError(
    403,
    "FINANCIAL_TITLE_FORBIDDEN",
    "permission_required",
    `Quick party registration requires the ${permission} permission.`,
  );
}

export function partyConflictError(): FinancialTitleError {
  return new FinancialTitleError(
    400,
    "FINANCIAL_TITLE_INVALID",
    "party_conflict",
    "Provide either party_id or party (quick registration), not both.",
  );
}

// B-LEG-M09-03a-v — o ator entra na ponte: fornecedor só se resolve pela visibilidade do cadastro
// (mesmo builder da rota /suppliers) e a criação rápida usa a MESMA regra de criação, no tx do chamador.
export type PartyBridgeActor = {
  readonly tenantId: string;
  readonly userId: string;
};

export interface PartyBridge {
  exists(actor: PartyBridgeActor, type: QuickPartyType, partyId: string): Promise<boolean>;
  resolveOrCreate(actor: PartyBridgeActor, type: QuickPartyType, payload: QuickPartyPayload): Promise<PartyBridgeResult>;
}

// Uma implementação serve memória E Prisma: opera sobre os contratos de repositório (que já expõem
// findByDocument/create/findById). No Prisma os repositórios são os wrappers RLS (tenant-first).
export class RepoPartyBridge implements PartyBridge {
  constructor(
    private readonly customers: CustomerRepository,
    private readonly suppliers: SupplierRepository,
  ) {}

  async exists(actor: PartyBridgeActor, type: QuickPartyType, partyId: string): Promise<boolean> {
    const found = type === "customer"
      ? await this.customers.findById(actor.tenantId, partyId)
      : await this.suppliers.withAccessUnit(actor, (unit) => findVisibleSupplierById(unit, actor, partyId));
    return found !== undefined;
  }

  async resolveOrCreate(actor: PartyBridgeActor, type: QuickPartyType, payload: QuickPartyPayload): Promise<PartyBridgeResult> {
    const tenantId = actor.tenantId;
    const actorUserId = actor.userId;
    if (payload.document !== undefined) {
      const document = payload.document;
      const matches = type === "customer"
        ? await this.customers.findByDocument(tenantId, document)
        : await this.suppliers.withAccessUnit(actor, (unit) => findVisibleSuppliersByDocument(unit, actor, document));
      if (matches.length > 1) throw ambiguousPartyError();
      if (matches.length === 1) {
        const match = matches[0]!;
        return { type, id: match.id, name: match.name, document: match.document, created: false };
      }
    }

    if (type === "customer") {
      const created = await this.customers.create({
        tenantId,
        name: payload.name,
        document: payload.document,
        phone: payload.phone,
        email: payload.email,
        address: payload.address,
        city: payload.city,
        state: payload.state,
        zipCode: payload.zipCode,
        notes: payload.notes,
        isActive: true,
        createdBy: actorUserId,
        updatedBy: actorUserId,
      });
      return { type, id: created.id, name: created.name, document: created.document, created: true };
    }

    const created = await this.suppliers.withAccessUnit(actor, async (unit) => {
      const input = {
        tenantId,
        name: payload.name,
        document: payload.document,
        email: payload.email,
        phone: payload.phone,
        address: payload.address,
        category: payload.category,
        notes: payload.notes,
        status: "active" as const,
        isActive: true,
        createdBy: actorUserId,
        updatedBy: actorUserId,
      };
      const desired = payload.accessScopes ?? [];
      // Prestador novo nasce completo também por aqui (a mesma regra de POST /suppliers).
      if (!(await unit.resolveAccess()).isLinkedDriver) {
        if (desired.length === 0) {
          throw new SupplierError(422, "SUPPLIER_INVALID", "access_scope_required", "Fornecedor novo precisa de pelo menos um vínculo de pátio ou filial.");
        }
        supplierScopeAlwaysRequired(desired);
        assertSupplierDocumentAndContact(input);
      }
      return createSupplierInUnit(unit, actor, input, desired);
    });
    return { type, id: created.id, name: created.name, document: created.document, created: true };
  }
}

let defaultBridgePromise: Promise<PartyBridge> | undefined;

// Resolver default (idioma dos serviços financeiros): memória fora de produção, Prisma quando
// CORE_SAAS_PERSISTENCE=prisma. Imports dinâmicos para não criar ciclo estático com os módulos de pessoa.
export async function createDefaultPartyBridge(): Promise<PartyBridge> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    const [customerModule, supplierModule] = await Promise.all([
      import("../customers/customer.service.js"),
      import("../suppliers/supplier.service.js"),
    ]);
    return new RepoPartyBridge(
      customerModule.getMemoryCustomerRepositoryForTests(),
      supplierModule.getMemorySupplierRepositoryForTests(),
    );
  }
  defaultBridgePromise ??= createPrismaPartyBridge();
  return defaultBridgePromise;
}

export function resetPartyBridgeRuntimeForTests(): void {
  defaultBridgePromise = undefined;
}

async function createPrismaPartyBridge(): Promise<PartyBridge> {
  const [customerModule, supplierModule] = await Promise.all([
    import("../customers/customer-prisma.repository.js"),
    import("../suppliers/supplier-prisma.repository.js"),
  ]);
  const [customers, suppliers] = await Promise.all([
    customerModule.createPrismaCustomerRepository(),
    supplierModule.createPrismaSupplierRepository(),
  ]);
  return new RepoPartyBridge(customers, suppliers);
}

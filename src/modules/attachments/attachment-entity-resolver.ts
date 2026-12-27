import type { FiscalManualDocumentServiceResolver } from "../fiscal/fiscal-manual-document.controller.js";
import type { Permission } from "../core-saas/permissions/catalog.js";
import type { ICoreSaasService } from "../core-saas/services/core-saas-service.interface.js";
import { canManageUserTarget, canReadUserTarget, isSamePerson } from "../core-saas/access-scope/user-access-scope.js";
import type { UsersReach } from "../core-saas/access-scope/user-target-reach.js";
import {
  AttachmentError,
  CUSTODY_DOCUMENT_ENTITY_TYPE,
  FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE,
  USER_TERM_IDENTITY_ENTITY_TYPE,
  OFFICIAL_SIGNATORY_SIGNATURE_ENTITY_TYPE,
  OFFICIAL_AUTHORITY_SEAL_ENTITY_TYPE,
  type AttachmentActorContext,
} from "./attachment.types.js";

// coreService só é exigido pela ASSINATURA dos factories das entidades; `.get()` (posse) não o usa.
// Resolvido pelo runtime (memory/prisma) e cacheado uma vez.
let coreServicePromise: Promise<ICoreSaasService> | undefined;
async function getCoreService(): Promise<ICoreSaasService> {
  if (!coreServicePromise) {
    const { createCoreSaasService } = await import("../core-saas/core-saas-runtime.js");
    coreServicePromise = createCoreSaasService();
  }
  return coreServicePromise;
}

/**
 * D-Ω4C-ANEXOS-RBAC / RN-ANEXO-01/03 — resolve entity_type → { get(posse), permissões HERDADAS }.
 * Sem permissão nova no catálogo: read(list/download)=`<ent>:read`, write(upload)=`<ent>:create`,
 * delete=`<ent>:update`. O `get()` de cada módulo já é TENANT-SCOPED (404 cross-tenant), então a POSSE
 * cai naturalmente para 404. allow-list v1 (D-Ω4C-ANEXOS-ENTITYTYPES): damage / fine / insurance_policy
 * / maintenance_order.
 */
export type ResolvedAttachmentEntity = { readonly id: string };

export type AttachmentEntityDescriptor = {
  readonly permRead: Permission;
  readonly permCreate: Permission;
  readonly permUpdate: Permission;
  // Permissões ADICIONAIS de leitura exigidas em CONJUNÇÃO com permRead (listar/baixar), não em OR.
  // Ausente/vazio = guarda única de hoje. Decisão 03/12 (D-MIG): custody_document usa esta lista para
  // exigir impound:read E legacy_archive:read_people.
  readonly additionalReadPermissions?: readonly Permission[];
  // O mesmo, para ESCRITA: exigidas em CONJUNÇÃO com permCreate (enviar) e com permUpdate (apagar).
  readonly additionalWritePermissions?: readonly Permission[];
  // Retorna a entidade se visível ao tenant do ator; undefined se ausente/cross-tenant (→ 404 posse).
  get(actor: AttachmentActorContext, entityId: string): Promise<ResolvedAttachmentEntity | undefined>;
  // Opcional: recusa ESCRITA (anexar/substituir/excluir) numa entidade FECHADA. Ex.: ofício anulado continua
  // baixável (download usa `get`), mas não aceita anexar nem apagar arquivo — a UI já escondia; o backend é a
  // autoridade final (§B2.4).
  assertWritable?(actor: AttachmentActorContext, entityId: string): Promise<void>;
};

export interface AttachmentEntityResolver {
  descriptorFor(entityType: string): AttachmentEntityDescriptor | undefined;
  entityTypes(): readonly string[];
}

class RegistryAttachmentEntityResolver implements AttachmentEntityResolver {
  constructor(private readonly registry: ReadonlyMap<string, AttachmentEntityDescriptor>) {}

  descriptorFor(entityType: string): AttachmentEntityDescriptor | undefined {
    return this.registry.get(entityType);
  }

  entityTypes(): readonly string[] {
    return [...this.registry.keys()];
  }
}

// Um erro "não encontrado" da entidade-alvo (statusCode 404) vira POSSE-falha (undefined). Qualquer
// outro erro (bug real) sobe — nunca é engolido.
function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "statusCode" in error && (error as { readonly statusCode?: unknown }).statusCode === 404;
}

async function resolveVia<T extends { readonly id: string }>(
  load: () => Promise<T>,
): Promise<ResolvedAttachmentEntity | undefined> {
  try {
    const entity = await load();
    return { id: entity.id };
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

let defaultResolver: AttachmentEntityResolver | undefined;

export function createDefaultAttachmentEntityResolver(resolveManualFiscal?: FiscalManualDocumentServiceResolver): AttachmentEntityResolver {
  if (resolveManualFiscal) return buildDefaultResolver(undefined, resolveManualFiscal);
  defaultResolver ??= buildDefaultResolver();
  return defaultResolver;
}

// B-SEG-ANEXO-GENERICO A2 — leitor do alcance ator × pessoa do descriptor `user_term_identity`. Em produção é
// o `resolveUsersReach` (uma leitura só, em lote: user-target-reach.ts). No servidor em memória ele responde
// organização inteira para o ator, então a prova da regra sem banco injeta o alcance por esta factory (DI;
// não toca o cache do singleton padrão).
export type AttachmentUserReachReader = (input: {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly userIds: readonly string[];
}) => Promise<UsersReach>;

export function createAttachmentEntityResolverWithUserReach(userReach: AttachmentUserReachReader): AttachmentEntityResolver {
  return buildDefaultResolver(userReach);
}

export function resetAttachmentEntityResolverForTests(): void {
  defaultResolver = undefined;
  coreServicePromise = undefined;
}

function buildDefaultResolver(
  userReach?: AttachmentUserReachReader,
  resolveManualFiscal: FiscalManualDocumentServiceResolver = async () => {
    const { createDefaultFiscalManualDocumentService } = await import("../fiscal/fiscal-manual-document.service.js");
    return createDefaultFiscalManualDocumentService();
  },
): AttachmentEntityResolver {
  const registry = new Map<string, AttachmentEntityDescriptor>();

  // Os 4 tipos da Frota (dano, multa, seguro, manutenção) pedem também a TELA da Frota, liberada por pessoa: sem ela o
  // anexo não se lista, não se baixa, não se envia e não se apaga — a mesma porta das rotas de cada módulo.
  registry.set("damage", {
    permRead: "damages:read",
    additionalReadPermissions: ["screen:fleet.damages"],
    additionalWritePermissions: ["screen:fleet.damages"],
    permCreate: "damages:create",
    permUpdate: "damages:update",
    get: (actor, entityId) =>
      resolveVia(async () => {
        const [{ createDefaultDamageService }, coreService] = await Promise.all([
          import("../damages/damage.service.js"),
          getCoreService(),
        ]);
        const service = await createDefaultDamageService(coreService);
        return service.get(actor, entityId);
      }),
  });

  registry.set("fine", {
    permRead: "fines:read",
    additionalReadPermissions: ["screen:fleet.fines"],
    additionalWritePermissions: ["screen:fleet.fines"],
    permCreate: "fines:create",
    permUpdate: "fines:update",
    get: (actor, entityId) =>
      resolveVia(async () => {
        const [{ createDefaultFineService }, coreService] = await Promise.all([
          import("../fines/fine.service.js"),
          getCoreService(),
        ]);
        const service = await createDefaultFineService(coreService);
        return service.get(actor, entityId);
      }),
  });

  registry.set("insurance_policy", {
    permRead: "insurance_policies:read",
    additionalReadPermissions: ["screen:fleet.insurance"],
    additionalWritePermissions: ["screen:fleet.insurance"],
    permCreate: "insurance_policies:create",
    permUpdate: "insurance_policies:update",
    get: (actor, entityId) =>
      resolveVia(async () => {
        const [{ createDefaultInsurancePolicyService }, coreService] = await Promise.all([
          import("../insurance-policies/insurance-policy.service.js"),
          getCoreService(),
        ]);
        const service = await createDefaultInsurancePolicyService(coreService);
        return service.get(actor, entityId);
      }),
  });

  registry.set("maintenance_order", {
    permRead: "maintenance_orders:read",
    additionalReadPermissions: ["screen:fleet.maintenance"],
    additionalWritePermissions: ["screen:fleet.maintenance"],
    permCreate: "maintenance_orders:create",
    permUpdate: "maintenance_orders:update",
    get: (actor, entityId) =>
      resolveVia(async () => {
        const { createDefaultMaintenanceOrderService } = await import("../maintenance-orders/maintenance-order.service.js");
        const service = await createDefaultMaintenanceOrderService();
        return service.get(actor, entityId);
      }),
  });

  // O comprovante é enviado para a sessão já existente, com o MESMO portão e alcance do balcão.
  registry.set("financial_cash_session", {
    permRead: "charging:settle",
    permCreate: "charging:settle",
    permUpdate: "charging:settle",
    additionalReadPermissions: ["screen:impound_settlement"],
    additionalWritePermissions: ["screen:impound_settlement"],
    get: (actor, entityId) => resolveVia(async () => {
      const { createDefaultYardCashSessionService } = await import("../financial-cash-sessions/yard-cash-session.service.js");
      return (await createDefaultYardCashSessionService()).attachmentTarget(actor, entityId, false);
    }),
    assertWritable: async (actor, entityId) => {
      const { createDefaultYardCashSessionService } = await import("../financial-cash-sessions/yard-cash-session.service.js");
      await (await createDefaultYardCashSessionService()).attachmentTarget(actor, entityId, true);
    },
  });

  // B-LEG-M12-11b — LOGO DA FILIAL (entity_type 'branch'). Mapeamento fora do padrão `<ent>:create` para
  // upload: enviar/trocar/remover o logo é ATUALIZAÇÃO da filial (`branches:update`), não criação de uma
  // filial nova; leitura/download do binário fica em `branches:read`. A posse é a filial na organização do
  // ator (BranchService.get é tenant-scoped; cross-tenant → 404). As rotas dedicadas
  // POST/GET/DELETE `/branches/:id/logo` consomem este descriptor via AttachmentService.
  registry.set("branch", {
    permRead: "branches:read",
    permCreate: "branches:update",
    permUpdate: "branches:update",
    get: (actor, entityId) =>
      resolveVia(async () => {
        const { createDefaultBranchService } = await import("../branches/branch.service.js");
        const service = await createDefaultBranchService();
        return service.get(actor, entityId);
      }),
    // Quem escreve no logotipo é quem escreve na filial. Fora do alcance, o mesmo 404 da filial que não existe.
    assertWritable: async (actor, entityId) => {
      const { createDefaultBranchService } = await import("../branches/branch.service.js");
      const service = await createDefaultBranchService();
      const writable = await resolveVia(async () => {
        await service.assertLogoWritable(actor, entityId); // FILIAL:porta-generica
        return { id: entityId };
      });
      if (!writable) throw new AttachmentError(404, "ATTACHMENT_ENTITY_NOT_FOUND", "entity_not_found", "The target entity was not found.");
    },
  });

  registry.set(FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE, {
    permRead: "fiscal_documents:read",
    permCreate: "fiscal_documents:issue",
    permUpdate: "fiscal_documents:issue",
    additionalWritePermissions: ["screen:patios:processo:nfse"],
    get: (actor, entityId) => resolveVia(async () => (await resolveManualFiscal()).attachmentTarget(actor, entityId)),
  });

  // B-LEG-M01-08 — arquivo (PDF/imagem) do ofício recebido pelo processo de custódia. Mesmo eixo das rotas do ofício:
  // ver/baixar sob impound:read; anexar e remover sob impound:notify. A posse é o ofício na organização do ator (404 fora).
  registry.set("impound_received_document", {
    permRead: "impound:read",
    permCreate: "impound:notify",
    permUpdate: "impound:notify",
    get: (actor, entityId) =>
      resolveVia(async () => {
        const { createDefaultReceivedDocumentService } = await import("../impound/impound.received-document.service.js");
        const service = await createDefaultReceivedDocumentService();
        return service.get(actor, entityId);
      }),
    assertWritable: async (actor, entityId) => {
      const { createDefaultReceivedDocumentService } = await import("../impound/impound.received-document.service.js");
      const service = await createDefaultReceivedDocumentService();
      const document = await service.get(actor, entityId);
      if (document.voidedAt) {
        throw new AttachmentError(409, "ATTACHMENT_ENTITY_VOIDED", "entity_voided", "Received document is voided; attachments cannot be added or removed.");
      }
    },
  });

  // B-LEG-M02-07 — documento do veículo anexado à custódia (T.R.V., CRLV, ofício, procuração, mandado).
  // Leitura (listar/baixar) sob impound:read E legacy_archive:read_people (decisão 03/12: ler o processo
  // NÃO basta para ler documento pessoal — procuração, mandado). Anexar sob impound:create; remover sob
  // impound:update. A posse é o PROCESSO de custódia na organização do ator (404 fora) — get() do
  // ImpoundService já é TENANT-SCOPED.
  registry.set(CUSTODY_DOCUMENT_ENTITY_TYPE, {
    permRead: "impound:read",
    additionalReadPermissions: ["legacy_archive:read_people"],
    permCreate: "impound:create",
    permUpdate: "impound:update",
    get: (actor, entityId) =>
      resolveVia(async () => {
        const { createDefaultImpoundService } = await import("../impound/impound.service.js");
        const service = await createDefaultImpoundService();
        return service.get(actor, entityId);
      }),
  });

  // B-SEG-ANEXO-GENERICO A2 (CA-10/CA-11/CA-13) — a assinatura/carteira segue o alcance da pessoa da ficha:
  // o MESMO predicado da ficha do usuário (users.routes.ts — canReadUserTarget/canManageUserTarget/isSamePerson),
  // com uma leitura em lote por porta (D-M02-6, P-SEG-USUARIO-ALVO-LEITURA/ALCANCE). Erro na leitura do alcance
  // sobe (está fora do resolveVia): nunca vira "pode".
  const readUserReach: AttachmentUserReachReader =
    userReach ??
    (async (input) => {
      const { resolveUsersReach } = await import("../core-saas/access-scope/user-target-reach.js");
      return resolveUsersReach(input);
    });
  // Uma leitura só decide as duas portas: visível (leitura) e gerenciável (escrita). Depois da existência vale
  // o id GRAVADO — o do caminho pode vir em maiúsculas (a mesma régua da ficha do usuário).
  const userIdentityTargetOf = async (actor: AttachmentActorContext, entityId: string) => {
    const visible = await resolveVia(async () => {
      const coreService = await getCoreService();
      return coreService.getUserForTenant(entityId, actor.tenantId);
    });
    if (!visible) return undefined;
    const reach = await readUserReach({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds: [visible.id] });
    const sameUser = isSamePerson(visible.id, actor.userId);
    const targetScope = reach.scopeOf(visible.id);
    return {
      id: visible.id,
      canRead: canReadUserTarget(reach.actorScope, targetScope, sameUser),
      canManage: canManageUserTarget(reach.actorScope, targetScope, sameUser),
    };
  };

  // B-LEG-M02-02 — imagem de assinatura/carteira usada na emissão de termos. Ler exige o mesmo ato
  // que emite o termo; escrever continua reservado à gestão de usuários.
  // getUserForTenant mascara usuário alheio/inexistente com 404.
  // B-SEG-ANEXO-GENERICO A2 — e o fora do alcance é o mesmo 404 do anexo ausente (sem oráculo de existência);
  // a própria pessoa sempre lê a própria imagem (isSamePerson), então a emissão de termos não muda; quem grava
  // é quem gere a pessoa — a própria pessoa restrita recebe 403 ao gravar (D-M02-6: acesso restrito).
  registry.set(USER_TERM_IDENTITY_ENTITY_TYPE, {
    permRead: "release:process",
    permCreate: "users.manage",
    permUpdate: "users.manage",
    get: async (actor, entityId) => {
      const target = await userIdentityTargetOf(actor, entityId);
      if (!target?.canRead) return undefined; // usuario-alvo=anexo-identidade-le
      return { id: target.id };
    },
    assertWritable: async (actor, entityId) => {
      const target = await userIdentityTargetOf(actor, entityId);
      // Fora do alcance é sempre o 404 da entidade ausente; 403 é só para quem já vê a ficha (ordem: posse,
      // chave, gerenciabilidade — a mesma do DELETE por id).
      if (!target?.canRead) {
        throw new AttachmentError(404, "ATTACHMENT_ENTITY_NOT_FOUND", "entity_not_found", "The target entity was not found.");
      }
      if (!target.canManage) {
        throw new AttachmentError(403, "ATTACHMENT_FORBIDDEN", "target_not_manageable", "The target user is outside the actor's access scope."); // usuario-alvo=anexo-identidade-gere
      }
    },
  });

  registry.set(OFFICIAL_SIGNATORY_SIGNATURE_ENTITY_TYPE, {
    permRead: "impound:notify",
    permCreate: "authority_credentials:manage",
    permUpdate: "authority_credentials:manage",
    get: (actor, entityId) => resolveVia(async () => {
      const service = await (await import("../letter-cadastros/letter-cadastros.service.js")).createDefaultLetterCadastrosService();
      return service.getSignatory(actor, entityId);
    }),
    assertWritable: async (actor, entityId) => {
      const service = await (await import("../letter-cadastros/letter-cadastros.service.js")).createDefaultLetterCadastrosService();
      await service.assertSignatoryWritable(actor, entityId);
    },
  });
  registry.set(OFFICIAL_AUTHORITY_SEAL_ENTITY_TYPE, {
    permRead: "impound:notify",
    permCreate: "impound:update",
    permUpdate: "impound:update",
    get: (actor, entityId) => resolveVia(async () => {
      const service = await (await import("../letter-cadastros/letter-cadastros.service.js")).createDefaultLetterCadastrosService();
      return service.getSeal(actor, entityId);
    }),
    assertWritable: async (actor, entityId) => {
      const service = await (await import("../letter-cadastros/letter-cadastros.service.js")).createDefaultLetterCadastrosService();
      await service.assertSealWritable(actor, entityId);
    },
  });

  const presentationProof = (entityType: "impound_presentation" | "process_notification"): AttachmentEntityDescriptor => {
    const isPresentation = entityType === "impound_presentation";
    const write: Permission = isPresentation ? "presentation:manage" : "impound:notify";
    const subject = async (actor: AttachmentActorContext, id: string) => {
      if (isPresentation) {
        const { createDefaultPresentationService } = await import("../impound/impound.presentation.service.js");
        return (await createDefaultPresentationService()).findProofSubject(actor, id);
      }
      const { createDefaultNotificationService } = await import("../impound/impound.notifications.service.js");
      return (await createDefaultNotificationService()).findProofSubject(actor, id);
    };
    return {
      permRead: isPresentation ? "presentation:read" : "impound:read_notifications",
      additionalReadPermissions: ["parties:read_personal"],
      permCreate: write,
      permUpdate: write,
      get: (actor, id) => resolveVia(async () => {
        const row = await subject(actor, id);
        if (!row) throw new AttachmentError(404, "ATTACHMENT_ENTITY_NOT_FOUND", "entity_not_found", "Attachment subject was not found.");
        return row;
      }),
      async assertWritable(actor, id) {
        if ((await subject(actor, id))?.closed) {
          throw new AttachmentError(409, "ATTACHMENT_RETAINED", "presentation_act_closed", "This act already has a recorded outcome.");
        }
      },
    };
  };
  registry.set("impound_presentation", presentationProof("impound_presentation"));
  registry.set("process_notification", presentationProof("process_notification"));

  return new RegistryAttachmentEntityResolver(registry);
}

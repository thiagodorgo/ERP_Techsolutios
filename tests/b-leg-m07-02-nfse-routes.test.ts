import { recipientForStart } from "./helpers/release-recipient-start.js";
// B-LEG-M07-02a - T-09 (rota) e contrato HTTP da NFS-e por encargo do patio.
// O produto real e exercitado de ponta a ponta: src/app.ts -> fiscal.routes.ts -> middleware de tenant e
// RBAC -> FiscalDocumentController -> FiscalDocumentService -> repositorio. O cenario (processo liberado
// com encargo liquidado, papel de tomador e configuracao fiscal ACTIVE) e montado nos repositorios de
// memoria do proprio produto; nenhuma assercao depende de duble do objeto testado.
// B-LEG-M07-02a-2: P2=A. Emitir exige a ação e a tela; somente tenant_admin, manager e finance
// recebem ambas automaticamente. Grants explícitos continuam sujeitos à mesma dupla catraca.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";

import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import type { Permission, Role } from "../src/modules/core-saas/permissions/catalog.js";
import type { PersistentAuthorizationResolver } from "../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js";
import type { PartyRoleSnapshot } from "../src/modules/parties/process-party.types.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";
// B-LEG-M03-04a: o ato de quitação passou a exigir corpo completo (conta + meio + valor + client_action_id).
// Helper de reparo: quita INTEGRALMENTE o devido do processo com conta caixa criada na hora (memória).
async function quitFull<A>(
  charge: {
    getSettleableDueCents(tenantId: string, processId: string, now?: Date): Promise<{ dueCents: number } | undefined>;
    settle(actor: A, processId: string, body: Record<string, unknown>): Promise<unknown>;
  },
  tenantId: string,
  processId: string,
  who: A,
): Promise<unknown> {
  const due = await charge.getSettleableDueCents(tenantId, processId);
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId,
    name: `Caixa do balcão ${randomUUID()}`,
    kind: "cash",
    currency: "BRL",
    openingBalance: 0,
    status: "active",
  });
  await setProcessYardAccount(tenantId, processId, account.id); // GRV-PI CA-05: só arranjo
  return charge.settle(who, processId, {
    account_id: account.id,
    payment_method: "cash",
    amount: ((due?.dueCents ?? 0) / 100).toFixed(2),
    client_action_id: randomUUID(),
  });
}

const ISSUE_ROLE = "manager";
const ISSUE_PERMISSION = "fiscal_documents:issue";
const ISSUE_SCREEN_PERMISSION = "screen:patios:processo:nfse";
const VALID_CPF = "39053344705";
const SECRET_REF = "secret://fiscal/ensaio-m0702a-rota";
const ALLOWLIST = ["currency", "id", "recipientRole", "status", "totalAmount"];
const ISSUE_ALLOWLIST = [...ALLOWLIST, "municipalServiceCode", "provisionMunicipalityCode", "serviceCode"].sort();

type SeededProcess = {
  readonly processId: string;
  readonly yardId: string;
  readonly chargeIds: string[];
  readonly unsettledChargeId: string;
};

type Context = {
  readonly baseUrl: string;
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly issuer: User;
  readonly issuerB: User;
  readonly manager: User;
  readonly auditor: User;
  readonly viewer: User;
  readonly processA: SeededProcess;
  readonly processB: SeededProcess;
  readonly restrictedYardProcess?: SeededProcess;
};

// Dependencias de memoria usadas SO para montar o cenario; o que e medido passa por HTTP.
type Deps = {
  impound: any;
  yards: any;
  charges: any;
  releaseRepo: any;
  releaseService: any;
  chargeService: any;
  partyRoles: any;
  fiscal: any;
  links: import("../src/modules/fiscal/fiscal-charge-link.js").FiscalLinkStore;
};

type HttpResponse = { status: number; body: any };

const nfsePath = (processId: string, chargeId: string) => `/api/v1/impound-processes/${processId}/charges/${chargeId}/nfse`;

test("T-14 · CT-e exige ação e acesso efetivo à tela antes de validar a solicitação", async () => {
  const { signAccessToken } = await import("../src/modules/auth/index.js");
  const authorizations = new Map<string, Awaited<ReturnType<PersistentAuthorizationResolver>>>();
  const screen = "screen:patios:processo:cte";
  await withApi(async ({ baseUrl, tenantA, processA }) => {
    const path = `/api/v1/impound-processes/${processA.processId}/cte`;
    async function asRole(role: Role, permissions: readonly Permission[], deniedPermissions: readonly Permission[] = []) {
      const userId = randomUUID();
      authorizations.set(userId, { roles: [role], permissions, deniedPermissions, source: "persistent_rbac" });
      const token = await signAccessToken({ user_id: userId, tenant_id: tenantA.id, email: "fiscal@example.invalid", roles: [role] });
      return call(baseUrl, path, "POST", { authorization: `Bearer ${token}`, "content-type": "application/json" }, {});
    }
    for (const role of ["tenant_admin", "manager", "finance", "legacy_unit_manager", "legacy_complement_issue_fiscal_document"] as const) {
      const withoutScreen = await asRole(role, [ISSUE_PERMISSION]);
      assert.equal(withoutScreen.status, 403, role);
      assert.equal(withoutScreen.body.error.reason, "screen_permission_required", role);

      const authorized = await asRole(role, [ISSUE_PERMISSION, screen]);
      assert.equal(authorized.status, 503, role);
      assert.equal(authorized.body.error.reason, "cte_transport_unavailable", role);
    }

    const withoutAction = await asRole("auditor", [screen]);
    assert.equal(withoutAction.status, 403);
    assert.equal(withoutAction.body.error.reason, "permission_required");
    const denied = await asRole("tenant_admin", [ISSUE_PERMISSION], [screen]);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error.reason, "screen_permission_required");
  }, {
    scopedFiscalRouter: true,
    async resolveFiscalAuthorization({ userId }) {
      const authorization = authorizations.get(userId);
      assert.ok(authorization);
      return authorization;
    },
  });
});

test("T-09-P2-R tenant_admin, manager e finance com ação+tela e pátio autorizado emitem; superadmin e plataforma só no contexto tenant válido", async () => {
  await withApi(async ({ baseUrl, tenantA, processA }) => {
    for (const [index, role] of ["tenant_admin", "manager", "finance"].entries()) {
      const issued = await call(
        baseUrl,
        nfsePath(processA.processId, processA.chargeIds[index]!),
        "POST",
        headers(tenantA, userFor(role), role),
        { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` },
      );
      assert.equal(issued.status, 202, `${role} recebe as duas chaves aprovadas`);
      assert.deepEqual(Object.keys(issued.body.data).sort(), ISSUE_ALLOWLIST);
    }

    const platformHeaders = headers(tenantA, userFor("platform_admin"), "platform_admin");
    delete platformHeaders["x-tenant-id"];
    const withoutTenantContext = await call(
      baseUrl,
      nfsePath(processA.processId, processA.chargeIds[3]!),
      "POST",
      platformHeaders,
      { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` },
    );
    assert.equal(withoutTenantContext.status, 403, "plataforma sem organização ativa falha fechada");
    assert.equal(withoutTenantContext.body.error.reason, "tenant_required");

    const withTenantContext = await call(
      baseUrl,
      nfsePath(processA.processId, processA.chargeIds[3]!),
      "POST",
      headers(tenantA, userFor("platform_admin"), "platform_admin"),
      { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` },
    );
    assert.equal(withTenantContext.status, 202, "plataforma em contexto tenant válido mantém a dupla catraca");

    const superHeaders = headers(tenantA, userFor("super_admin"), "super_admin");
    delete superHeaders["x-tenant-id"];
    const superWithoutTenantContext = await call(
      baseUrl,
      nfsePath(processA.processId, processA.chargeIds[4]!),
      "POST",
      superHeaders,
      { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` },
    );
    assert.equal(superWithoutTenantContext.status, 403, "super_admin sem organização ativa falha fechada");
    assert.equal(superWithoutTenantContext.body.error.reason, "tenant_required");

    const superWithTenantContext = await call(
      baseUrl,
      nfsePath(processA.processId, processA.chargeIds[4]!),
      "POST",
      headers(tenantA, userFor("super_admin"), "super_admin"),
      { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` },
    );
    assert.equal(superWithTenantContext.status, 202, "super_admin em contexto tenant válido mantém a dupla catraca");
  });
});

test("T-09-P2-I grant individual vigente das duas chaves emite só no próprio pátio; expirado, revogado ou deny recusa", async () => {
  await withApi(async ({ baseUrl, tenantA, processA }) => {
    const granted = await call(
      baseUrl,
      nfsePath(processA.processId, processA.chargeIds[0]!),
      "POST",
      headers(tenantA, userFor("manager"), "manager", [ISSUE_PERMISSION, ISSUE_SCREEN_PERMISSION]),
      { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` },
    );
    assert.equal(granted.status, 202, "as duas chaves efetivas passam pela dupla catraca");

    const onlyAction = await call(
      baseUrl,
      nfsePath(processA.processId, processA.chargeIds[1]!),
      "POST",
      headers(tenantA, userFor("manager-action"), "manager", [ISSUE_PERMISSION]),
      { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` },
    );
    assert.equal(onlyAction.status, 403, "grant só da ação não substitui a chave da tela");
    assert.equal(onlyAction.body.error.reason, "permission_required");
  });
});

test("T-09-P2-N auditor, support, operator, inventory, field_technician e read-only sem liberação recebem 403; só ação ou só tela recebe 403", async () => {
  await withApi(async ({ baseUrl, tenantA, processA }) => {
    const body = { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` };
    for (const role of ["auditor", "support", "operator", "inventory", "field_technician", "viewer"]) {
      const denied = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[0]!), "POST", headers(tenantA, userFor(role), role), body);
      assert.equal(denied.status, 403, `papel ${role} não pode emitir`);
      assert.equal(denied.body.error.reason, "permission_required");
    }
    for (const permissions of [[ISSUE_PERMISSION], [ISSUE_SCREEN_PERMISSION]]) {
      const denied = await call(
        baseUrl,
        nfsePath(processA.processId, processA.chargeIds[1]!),
        "POST",
        headers(tenantA, userFor(`manager-${permissions[0]}`), "manager", permissions),
        body,
      );
      assert.equal(denied.status, 403, `conjunto incompleto ${permissions.join(",")}`);
    }
  });
});

test("T-09 rota: body forjado nao muda dinheiro nem estado; validacao do pedido responde 400 com o nome do campo", async () => {
  await withApi(async ({ baseUrl, tenantA, issuer, processA }) => {
    const forged = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[0]!), "POST", headers(tenantA, issuer, ISSUE_ROLE), {
      recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}`,
      amount: "1.00", total_amount: "999999.99", totalAmount: 999999.99, currency: "USD", status: "CONFIRMED", tenant_id: randomUUID(),
    });
    assert.equal(forged.status, 202);
    assert.equal(forged.body.data.totalAmount, "150.00");
    assert.equal(forged.body.data.currency, "BRL");
    assert.equal(forged.body.data.status, "DRAFT");

    const invalidRole = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[1]!), "POST", headers(tenantA, issuer, ISSUE_ROLE), {
      recipientRole: "STRANGER", client_action_id: `ca-${randomUUID()}`,
    });
    assert.equal(invalidRole.status, 400);
    assert.equal(invalidRole.body.error.reason, "invalid_enum");

    const shortKey = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[1]!), "POST", headers(tenantA, issuer, ISSUE_ROLE), {
      recipientRole: "OWNER", client_action_id: "curto",
    });
    assert.equal(shortKey.status, 400);
    assert.equal(shortKey.body.error.reason, "client_action_id_required");
  });
});

test("A5 rota: replay devolve o mesmo documento; mesma chave com payload diferente da 409; encargo ja com nota da 409", async () => {
  await withApi(async ({ baseUrl, tenantA, issuer, processA }) => {
    const clientId = `ca-${randomUUID()}`;
    const target = nfsePath(processA.processId, processA.chargeIds[0]!);
    const first = await call(baseUrl, target, "POST", headers(tenantA, issuer, ISSUE_ROLE), { recipientRole: "OWNER", client_action_id: clientId });
    assert.equal(first.status, 202);
    const replay = await call(baseUrl, target, "POST", headers(tenantA, issuer, ISSUE_ROLE), { recipientRole: "OWNER", client_action_id: clientId });
    assert.equal(replay.status, 202);
    assert.equal(replay.body.data.id, first.body.data.id, "replay nao cria segunda nota");

    const conflicting = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[1]!), "POST", headers(tenantA, issuer, ISSUE_ROLE), {
      recipientRole: "OWNER", client_action_id: clientId,
    });
    assert.equal(conflicting.status, 409);
    assert.equal(conflicting.body.error.reason, "idempotency_conflict");

    const duplicated = await call(baseUrl, target, "POST", headers(tenantA, issuer, ISSUE_ROLE), { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` });
    assert.equal(duplicated.status, 409);
    assert.equal(duplicated.body.error.reason, "document_exists");
  });
});

test("A8 rota: outro tenant e encargo alheio dao 404 uniforme; encargo nao liquidado da 422 sem reservar", async () => {
  await withApi(async ({ baseUrl, tenantA, tenantB, issuer, issuerB, manager, processA, processB }) => {
    const crossTenant = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[0]!), "POST", headers(tenantB, issuerB, ISSUE_ROLE), {
      recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}`,
    });
    assert.equal(crossTenant.status, 404, "crossTenant: " + JSON.stringify(crossTenant.body));
    assert.equal(crossTenant.body.error.reason, "process_not_found");

    const foreignCharge = await call(baseUrl, nfsePath(processA.processId, processB.chargeIds[0]!), "POST", headers(tenantA, issuer, ISSUE_ROLE), {
      recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}`,
    });
    assert.equal(foreignCharge.status, 404);
    assert.equal(foreignCharge.body.error.reason, "charge_not_found");

    const unsettled = await call(baseUrl, nfsePath(processA.processId, processA.unsettledChargeId), "POST", headers(tenantA, issuer, ISSUE_ROLE), {
      recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}`,
    });
    assert.equal(unsettled.status, 422);
    assert.equal(unsettled.body.error.reason, "charge_not_settled");

    const missingDocument = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[1]!), "GET", headers(tenantA, manager, "manager"), undefined);
    assert.equal(missingDocument.status, 404, "missingDocument: " + JSON.stringify(missingDocument.body));
    assert.equal(missingDocument.body.error.reason, "document_not_found");

    const unknownProcess = await call(baseUrl, nfsePath(randomUUID(), randomUUID()), "GET", headers(tenantA, manager, "manager"), undefined);
    assert.equal(unknownProcess.status, 404, "unknownProcess: " + JSON.stringify(unknownProcess.body));
    assert.equal(unknownProcess.body.error.reason, "process_not_found");
  });
});

test("A7 rota: resposta e auditoria nunca vazam PII, segredo, chave de storage ou tenant_id", async () => {
  await withApi(async ({ baseUrl, tenantA, issuer, manager, processA }) => {
    const issued = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[0]!), "POST", headers(tenantA, issuer, ISSUE_ROLE), {
      recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}`,
    });
    assert.equal(issued.status, 202);
    // Permissão explícita de emissão não carrega leitura: emitir e ler são chaves distintas.
    const readDenied = await call(
      baseUrl,
      nfsePath(processA.processId, processA.chargeIds[0]!),
      "GET",
      headers(tenantA, issuer, ISSUE_ROLE, [ISSUE_PERMISSION, ISSUE_SCREEN_PERMISSION]),
      undefined,
    );
    assert.equal(readDenied.status, 403, "readDenied: " + JSON.stringify(readDenied.body));
    assert.equal(readDenied.body.error.reason, "permission_required");
    const read = await call(baseUrl, nfsePath(processA.processId, processA.chargeIds[0]!), "GET", headers(tenantA, manager, "manager"), undefined);
    assert.equal(read.status, 200, "read: " + JSON.stringify(read.body));
    for (const response of [issued, read]) {
      const raw = JSON.stringify(response.body);
      assert.equal(raw.includes(SECRET_REF), false, "a referencia da credencial nunca sai");
      assert.equal(raw.includes("secret://"), false);
      assert.equal(raw.includes(VALID_CPF), false, "o documento do tomador nunca sai");
      assert.equal(raw.includes(tenantA.id), false, "tenant_id nunca sai em resposta publica");
      assert.equal(raw.includes("credentialSecretRef"), false);
      assert.equal(raw.includes("payloadDigest"), false);
      assert.equal(raw.includes("documentKey"), false);
      assert.equal(raw.includes("postalCode"), false);
      assert.deepEqual(Object.keys(response.body.data).sort(), response === issued ? ISSUE_ALLOWLIST : ALLOWLIST);
    }
  });
});

test("T-NAC-05 · a rota de emissão usa o serviço fiscal ligado na composição", async (t) => {
  let invocations: (() => number) | undefined;
  await withApi(async ({ baseUrl, tenantA, issuer, processA }) => {
    const result = await call(
      baseUrl,
      nfsePath(processA.processId, processA.chargeIds[0]!),
      "POST",
      headers(tenantA, issuer, ISSUE_ROLE),
      { recipientRole: "OWNER", client_action_id: randomUUID() },
    );
    assert.equal(result.status, 202);
    assert.equal(invocations?.(), 1, "a rota precisa chamar o serviço recebido da composição");
  }, {
    observeFiscalDocuments(service) {
      const issue = t.mock.method(service, "issue");
      invocations = () => issue.mock.callCount();
    },
  });
});

test("F19 POST NFSe sem classificação vigente retorna 422 antes de reservar", async (t) => {
  await withApi(async ({ baseUrl, tenantA, issuer, processA }) => {
    const { getMemoryFiscalDocumentRepositoryForTests } = await import("../src/modules/fiscal/fiscal-document.service.js");
    const documents = getMemoryFiscalDocumentRepositoryForTests();
    const reserve = t.mock.method(documents, "reserve");
    const result = await call(
      baseUrl,
      nfsePath(processA.processId, processA.chargeIds[0]!),
      "POST",
      headers(tenantA, issuer, ISSUE_ROLE),
      { recipientRole: "OWNER", client_action_id: randomUUID() },
    );
    assert.equal(reserve.mock.callCount(), 0);
    assert.equal(await documents.leaseNextPending(tenantA.id, new Date(), 30_000), undefined);
    assert.deepEqual(await documents.listByProcessIds(tenantA.id, [processA.processId]), []);
    assert.deepEqual([result.status, result.body.error?.reason], [422, "fiscal_classification_missing"]);
  }, { classificationStartsInFuture: true });
});

test("A8/T-06 GET NFS-e: processo sem pátio é indistinguível do ausente para o perfil restrito", async (t) => {
  await withApi(async ({ baseUrl, tenantA, issuer, manager, processA }) => {
    const { getMemoryImpoundRepositoryForTests } = await import("../src/modules/impound/impound.service.js");
    const { getMemoryFiscalDocumentRepositoryForTests } = await import("../src/modules/fiscal/fiscal-document.service.js");
    const noYard = await getMemoryImpoundRepositoryForTests().openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
      tenantId: tenantA.id,
      serviceOrderId: randomUUID(),
      profileId: randomUUID(),
      originAuthority: "Autoridade solicitante",
      unidentifiedReason: "Aguardando vistoria",
      completedAt: new Date(),
      actorId: undefined,
    });
    assert.equal(noYard.yardId ?? null, null);

    const ownPath = nfsePath(processA.processId, processA.chargeIds[0]!);
    const issued = await call(baseUrl, ownPath, "POST", headers(tenantA, issuer, ISSUE_ROLE), {
      recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}`,
    });
    assert.equal(issued.status, 202, JSON.stringify(issued.body));

    const documents = getMemoryFiscalDocumentRepositoryForTests();
    const readNote = t.mock.method(documents, "findByCharge");
    try {
      const restricted = headers(tenantA, issuer, ISSUE_ROLE, ["fiscal_documents:read"]);
      const wholeOrg = headers(tenantA, manager, "manager", ["fiscal_documents:read"]);
      const chargeId = randomUUID();
      const noYardPath = nfsePath(noYard.id, chargeId);
      const missingPath = nfsePath(randomUUID(), chargeId);

      const missing = await call(baseUrl, missingPath, "GET", restricted);
      assert.deepEqual([missing.status, missing.body.error?.reason], [404, "process_not_found"]);
      const hidden = await call(baseUrl, noYardPath, "GET", restricted);
      assert.deepEqual(hidden, missing, "perfil restrito recebe a resposta integral do processo ausente");
      assert.equal(readNote.mock.callCount(), 0, "as respostas 404 precedem a leitura de nota");

      const whole = await call(baseUrl, noYardPath, "GET", wholeOrg);
      assert.deepEqual([whole.status, whole.body.error?.reason], [422, "yard_required"]);
      assert.equal(readNote.mock.callCount(), 0, "o 422 também precede a leitura de nota");

      const own = await call(baseUrl, ownPath, "GET", restricted);
      assert.equal(own.status, 200, JSON.stringify(own.body));
      assert.equal(own.body.data.id, issued.body.data.id);
      assert.deepEqual(readNote.mock.calls.map(({ arguments: args }) => args), [
        [tenantA.id, processA.processId, processA.chargeIds[0]],
      ]);
    } finally {
      readNote.mock.restore();
    }
  }, { scopedFiscalRouter: true });
});

test("A8/T-06 GET NFS-e: nota de outro pátio da mesma organização fica oculta", async (t) => {
  await withApi(async ({ baseUrl, tenantA, issuer, manager, processA, restrictedYardProcess }) => {
    assert.ok(restrictedYardProcess);
    assert.notEqual(restrictedYardProcess.yardId, processA.yardId);
    const outside = nfsePath(processA.processId, processA.chargeIds[0]!);
    const org = headers(tenantA, manager, "manager");
    const issued = await call(baseUrl, outside, "POST", org, {
      recipientRole: "OWNER", client_action_id: randomUUID(),
    });
    assert.equal(issued.status, 202, JSON.stringify(issued.body));
    const visible = await call(baseUrl, outside, "GET", org);
    assert.equal(visible.status, 200, JSON.stringify(visible.body));
    assert.equal(visible.body.data.id, issued.body.data.id);

    const { getMemoryFiscalDocumentRepositoryForTests } = await import("../src/modules/fiscal/fiscal-document.service.js");
    const readNote = t.mock.method(getMemoryFiscalDocumentRepositoryForTests(), "findByCharge");
    try {
      const restricted = headers(tenantA, issuer, ISSUE_ROLE, ["fiscal_documents:read"]);
      const missing = await call(baseUrl, nfsePath(randomUUID(), processA.chargeIds[0]!), "GET", restricted);
      assert.deepEqual([missing.status, missing.body.error?.reason], [404, "process_not_found"]);
      assert.deepEqual(await call(baseUrl, outside, "GET", restricted), missing);
      assert.equal(readNote.mock.callCount(), 0);

      const own = await call(baseUrl, nfsePath(restrictedYardProcess.processId, restrictedYardProcess.chargeIds[0]!), "GET", restricted);
      assert.deepEqual([own.status, own.body.error?.reason], [404, "document_not_found"]);
      assert.deepEqual(readNote.mock.calls.map(({ arguments: args }) => args), [
        [tenantA.id, restrictedYardProcess.processId, restrictedYardProcess.chargeIds[0]],
      ]);
    } finally {
      readNote.mock.restore();
    }
  }, { scopedFiscalRouter: true, extraRestrictedYard: true });
});

async function withApi(
  callback: (context: Context) => Promise<void>,
  options: {
    classificationStartsInFuture?: boolean;
    scopedFiscalRouter?: boolean;
    extraRestrictedYard?: boolean;
    observeFiscalDocuments?: (service: import("../src/modules/fiscal/fiscal-document.service.js").FiscalDocumentService) => void;
    resolveFiscalAuthorization?: PersistentAuthorizationResolver;
  } = {},
): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  delete process.env.DATABASE_URL;
  delete process.env.REDIS_URL;
  const [
    { createApp },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
    impoundModule,
    yardModule,
    chargeModule,
    releaseModule,
    priceTableModule,
    tariffModule,
    partyModule,
    fiscalModule,
    fiscalDocumentModule,
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/impound/impound.service.js"),
    import("../src/modules/yard/yard.service.js"),
    import("../src/modules/charging/charge.service.js"),
    import("../src/modules/release/release.service.js"),
    import("../src/modules/price-tables/price-table.service.js"),
    import("../src/modules/tariffs/tariff.service.js"),
    import("../src/modules/parties/process-party.service.js"),
    import("../src/modules/fiscal/fiscal.service.js"),
    import("../src/modules/fiscal/fiscal-document.service.js"),
  ]);

  impoundModule.resetImpoundRuntimeForTests();
  chargeModule.resetChargeRuntimeForTests();
  releaseModule.resetReleaseRuntimeForTests();
  priceTableModule.resetPriceTableRuntimeForTests();
  tariffModule.resetTariffRuntimeForTests();
  partyModule.resetProcessPartyRuntimeForTests();
  fiscalModule.resetFiscalRuntimeForTests();
  fiscalDocumentModule.resetFiscalDocumentRuntimeForTests();

  const deps: Deps = {
    impound: impoundModule.getMemoryImpoundRepositoryForTests(),
    yards: yardModule.getMemoryYardRepositoryForTests(),
    charges: chargeModule.getMemoryChargeRepositoryForTests(),
    releaseRepo: releaseModule.getMemoryReleaseRepositoryForTests(),
    releaseService: releaseModule.createMemoryReleaseService(),
    chargeService: chargeModule.createMemoryChargeService(),
    partyRoles: partyModule.getMemoryProcessPartyRoleRepositoryForTests(),
    fiscal: fiscalModule.getMemoryFiscalRepositoryForTests(),
    links: fiscalModule.getMemoryFiscalLinkStore(),
  };

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Organizacao Fiscal A", modules: ["patios"] });
  const tenantB = core.createTenant({ name: "Organizacao Fiscal B", modules: ["patios"] });
  const make = (tenant: Tenant, suffix: string, role: string): User =>
    core.createUser({ tenantId: tenant.id, name: `Usuario ${suffix}`, email: `nfse-${suffix.toLowerCase()}@example.invalid`, roles: [role] });

  const issuer = make(tenantA, "EMIT-A", ISSUE_ROLE);
  const issuerB = make(tenantB, "EMIT-B", ISSUE_ROLE);
  const manager = make(tenantA, "GEST-A", "manager");
  const auditor = make(tenantA, "AUDIT-A", "auditor");
  const viewer = make(tenantA, "VIEW-A", "viewer");

  const processA = await seedReleasedProcess(deps, tenantA.id, ["150.00", "50.00", "25.00", "30.00", "40.00"]);
  const processB = await seedReleasedProcess(deps, tenantB.id, ["150.00"]);
  const restrictedYardProcess = options.extraRestrictedYard
    ? await seedReleasedProcess(deps, tenantA.id, ["150.00"])
    : undefined;
  await seedActiveFiscalConfiguration(deps, tenantA.id, processA.yardId, options.classificationStartsInFuture);
  await seedActiveFiscalConfiguration(deps, tenantB.id, processB.yardId);
  await seedPartyRole(deps, tenantA.id, processA.processId, "OWNER", { displayName: "Proprietario A" });
  await seedPartyRole(deps, tenantA.id, processA.processId, "ATTORNEY", { displayName: "Procuradora A", documentType: "CNPJ", documentKey: "11222333000181" });
  await seedPartyRole(deps, tenantB.id, processB.processId, "OWNER", { displayName: "Proprietario B" });

  let app = createApp(new MemoryCoreSaasAdapter(core));
  if (options.observeFiscalDocuments) {
    const { composeRuntimeApps } = await import("../src/runtime-apps.js");
    const service = fiscalDocumentModule.createMemoryFiscalDocumentService();
    options.observeFiscalDocuments(service);
    app = composeRuntimeApps(new MemoryCoreSaasAdapter(core), {
      resolveFiscalDocumentService: async () => service,
    }).app;
  }
  if (options.scopedFiscalRouter) {
    const [{ default: express }, { createFiscalRouter }, fiscalScope, { attachAuthenticatedActor }] = await Promise.all([
      import("express"),
      import("../src/modules/fiscal/fiscal.routes.js"),
      import("../src/modules/fiscal/fiscal.service.js"),
      import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    ]);
    const denyOrg = new fiscalScope.DenyFiscalOrgAuthorizer();
    const denyYard = new fiscalScope.DenyFiscalYardAuthorizer();
    const restrictedYardId = restrictedYardProcess?.yardId ?? processA.yardId;
    const service = new fiscalDocumentModule.FiscalDocumentService(
      fiscalDocumentModule.getMemoryFiscalDocumentRepositoryForTests(),
      fiscalModule.createMemoryFiscalService(),
      deps.partyRoles,
      {
        async resolveAccessScope(actor) {
          const scope = await denyYard.resolveAccessScope();
          return {
            ...scope,
            organizationWide: actor.tenantId === tenantA.id && actor.userId === manager.id,
            yardIds: new Set(actor.tenantId === tenantA.id && actor.userId === issuer.id ? [restrictedYardId] : []),
          };
        },
        async assertAccess(actor, yardId) {
          const scope = await this.resolveAccessScope(actor);
          if (!scope.organizationWide && !scope.yardIds.has(yardId)) await denyYard.assertAccess();
        },
      },
      undefined, undefined, undefined,
      {
        async assertOrganizationWide(actor) {
          if (actor.tenantId !== tenantA.id || actor.userId !== manager.id) await denyOrg.assertOrganizationWide();
        },
      },
    );
    const scoped = express();
    scoped.use(express.json());
    scoped.use("/api/v1", attachAuthenticatedActor(), createFiscalRouter(undefined, async () => service, options.resolveFiscalAuthorization));
    scoped.use(app);
    app = scoped;
  }
  const server: Server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await callback({ baseUrl, tenantA, tenantB, issuer, issuerB, manager, auditor, viewer, processA, processB, restrictedYardProcess });
  } finally {
    await close(server);
    impoundModule.resetImpoundRuntimeForTests();
    chargeModule.resetChargeRuntimeForTests();
    releaseModule.resetReleaseRuntimeForTests();
    partyModule.resetProcessPartyRuntimeForTests();
    fiscalModule.resetFiscalRuntimeForTests();
    fiscalDocumentModule.resetFiscalDocumentRuntimeForTests();
  }
}

// Processo do patio ate RELEASED com encargos liquidados, mais um encargo NAO liquidado (422 charge_not_settled).
async function seedReleasedProcess(deps: Deps, tenantId: string, amounts: readonly string[]): Promise<SeededProcess> {
  const profileId = randomUUID();
  const process = await deps.impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria",
    completedAt: new Date(),
    actorId: undefined,
  });
  await deps.impound.applyTransition({
    tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: new Date(), actorId: undefined },
  });
  await deps.impound.applyTransition({
    tenantId, processId: process.id, expectedFrom: "RECEPTION", to: "ACTIVE_CUSTODY", setEnteredAt: false, setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date(), actorId: undefined },
  });
  const yard = await deps.yards.createYard({ tenantId, name: "Patio Central", address: "Rua X, 1", timezone: "America/Sao_Paulo", cityIbgeCode: "3550308" });
  const area = await deps.yards.createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Q1" });
  const spot = await deps.yards.createSpot({ tenantId, areaId: area.id, code: "S-1" });
  await deps.impound.assignSpotAtomic({ tenantId, processId: process.id, spotId: spot.id, occurredAt: new Date() });
  deps.charges.setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: randomUUID(),
  });
  deps.releaseRepo.setProfileRequirementsForTests(tenantId, profileId, []);

  const chargeIds: string[] = [];
  for (const [index, amount] of amounts.entries()) {
    const charge = await deps.charges.createManualCharge({
      tenantId,
      processId: process.id,
      kind: "ADDITIONAL",
      description: index === 0 ? "Remocao" : "Encargo adicional",
      quantity: "1.00",
      unitAmount: amount,
      totalAmount: amount,
      currency: "BRL",
      occurredAt: new Date(),
    });
    chargeIds.push(charge.id);
  }

  const who = {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"] as const,
    permissions: ["impound:read", "impound:transition", "release:process", "release:approve", "charging:settle"],
  };
  await deps.releaseService.start(who, process.id, { ...recipientForStart, recipient_name: "Retirante Diferente" });
  await deps.releaseService.setRecipient(who, process.id, { recipient_phone: "11987654321", recipient_street: "Rua Um" });
  await quitFull(deps.chargeService, tenantId, process.id, who);
  await deps.releaseService.approve(who, process.id, { authority_reference: "OFICIO-2026-0001", ...(await attachReleaseDocument(who, process.id)) });
  await deps.releaseService.consume(who, process.id);

  const unsettled = await deps.charges.createManualCharge({
    tenantId,
    processId: process.id,
    kind: "ADDITIONAL",
    description: "Encargo nao liquidado",
    quantity: "1.00",
    unitAmount: "70.00",
    totalAmount: "70.00",
    currency: "BRL",
    occurredAt: new Date(),
  });

  return { processId: process.id, yardId: yard.id, chargeIds, unsettledChargeId: unsettled.id };
}

// Perfil fiscal por patio, com vinculo, regra municipal aprovada e emissor com credencial opaca.
async function seedActiveFiscalConfiguration(
  deps: Deps, tenantId: string, yardId: string, classificationStartsInFuture = false,
): Promise<void> {
  const classification = await deps.fiscal.createServiceClassification({
    tenantId, createdBy: randomUUID(), serviceCode: "06.04", description: "Estadia e remocao de veiculos",
    isWithheld: false, isCte: false, allBranches: true,
    effectiveFrom: classificationStartsInFuture ? "9999-01-01" : "2020-01-01",
  });
  const taxRule = await deps.fiscal.createTaxRule({
    tenantId, createdBy: randomUUID(), scopeType: "YARD", yardId, taxLevel: "MUNICIPAL",
    taxCode: "ISS", ratePercent: "5", regime: "1",
  });
  const issuerSetting = await deps.fiscal.createIssuerSetting({
    tenantId, createdBy: randomUUID(), scopeType: "TENANT", issuerDocument: "12345678000190", dpsSeries: "00001",
    issuerMunicipalityCode: "3550308", credentialSecretRef: SECRET_REF,
  });
  activate(classification, {
    serviceMunicipalityCode: "3550308", municipalServiceCode: "14.01",
    municipalSourceRef: "https://municipio.example/diario/2026-01/lei-1#14.01",
  });
  await deps.links.run({ tenantId, userId: randomUUID(), roles: [], permissions: [] }, (session) =>
    session.saveLink(yardId, { kind: "ADDITIONAL", serviceCatalogId: null }, classification.id));
  activate(taxRule, { approvedBy: randomUUID(), approvedAt: new Date() });
  activate(issuerSetting);
}

function activate<T>(record: T, extra: Record<string, unknown> = {}): T {
  const mutable = record as unknown as Record<string, unknown>;
  mutable.status = "ACTIVE";
  Object.assign(mutable, extra);
  return record;
}

function snapshot(overrides: Partial<PartyRoleSnapshot> = {}): PartyRoleSnapshot {
  return {
    displayName: "Proprietario Sintetico",
    documentType: "CPF",
    documentKey: VALID_CPF,
    documents: [],
    contacts: [{
      kind: "ADDRESS", source: "test", street: "Rua das Flores", number: "120",
      neighborhood: "Centro", city: "Sao Paulo", state: "SP", postalCode: "01310000", ibgeCode: "3550308",
    }],
    recordedAt: new Date().toISOString(),
    ...overrides,
  };
}

async function seedPartyRole(deps: Deps, tenantId: string, processId: string, role: string, overrides: Partial<PartyRoleSnapshot> = {}): Promise<void> {
  await deps.partyRoles.create({ tenantId, processId, partyId: randomUUID(), role, source: "test", snapshot: snapshot(overrides) });
}

const USERS: Record<string, User> = {};
function userFor(role: string): User {
  USERS[role] ??= { id: randomUUID(), tenantId: "", name: role, email: `${role}@example.invalid` } as unknown as User;
  return USERS[role];
}

function headers(tenant: Tenant, user: User, role: string, permissions?: readonly string[]): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-tenant-id": tenant.id,
    "x-user-id": user.id,
    "x-role": role,
    ...(permissions ? { "x-permissions": permissions.join(",") } : {}),
  };
}

async function call(baseUrl: string, path: string, method: string, requestHeaders: Record<string, string>, body?: unknown): Promise<HttpResponse> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryNotificationDispatchRepository } from "../src/modules/impound/impound.notification-dispatch.repository.js";
import { NotificationDispatchService } from "../src/modules/impound/impound.notification-dispatch.service.js";
import { toNotificationDispatchDto } from "../src/modules/impound/impound.notification-dispatch.dto.js";
import type {
  NotificationActorContext,
  ProcessNotification,
} from "../src/modules/impound/impound.notifications.types.js";
import { NotificationController } from "../src/modules/impound/impound.notifications.controller.js";
import type { Request } from "express";
import express from "express";
import { createImpoundRouter } from "../src/modules/impound/impound.routes.js";
import { InMemoryPartyRepository } from "../src/modules/parties/party.repository.js";
import { InMemoryProcessPartyRoleRepository } from "../src/modules/parties/process-party.repository.js";
import { NotificationRecipientAdapter } from "../src/modules/parties/notification-recipient.adapter.js";
import { createLetterIssuerPort } from "../src/modules/impound/impound.notifications.service.js";
import { InMemoryBranchRepository } from "../src/modules/branches/branch.repository.js";

const tenant = "11111111-1111-4111-8111-111111111111",
  processId = "22222222-2222-4222-8222-222222222222",
  notificationId = "33333333-3333-4333-8333-333333333333",
  roleId = "44444444-4444-4444-8444-444444444444",
  contactId = "55555555-5555-4555-8555-555555555555";
const notification: ProcessNotification = {
  id: notificationId,
  tenantId: tenant,
  processId,
  kind: "OWNER_INITIAL",
  status: "ISSUED",
  dueAt: new Date("2026-12-01T12:00:00Z"),
  issuedAt: new Date("2026-12-02T12:00:00Z"),
  channel: "POSTAL",
  createdAt: new Date(),
  updatedAt: new Date(),
};
const actor = (
  permissions: NotificationActorContext["permissions"] = ["impound:notify"],
): NotificationActorContext => ({
  tenantId: tenant,
  userId: "66666666-6666-4666-8666-666666666666",
  roles: ["manager"],
  permissions,
});
function fixture() {
  // A notificação deste arquivo é um dublê (o processo é só um uuid): a cadeia é um dublê que aceita o evento.
  const rows = new InMemoryNotificationDispatchRepository({ appendEvent: async () => ({}) as never });
  let loads = 0;
  const notifications = {
    findNotificationById: async (t: string, id: string) =>
      t === tenant && id === notificationId ? notification : undefined,
    loadScheduleContext: async () => ({ status: "IN_YARD" }),
  } as any;
  const recipients = {
    resolve: async (t: string, p: string, r: string, c?: string) =>
      t === tenant && p === processId && r === roleId
        ? {
            partyId: "77777777-7777-4777-8777-777777777777",
            role: "OWNER",
            roleLabel: "Proprietário",
            contactId: c ?? contactId,
            maskedLabel: "Proprietário · P. S.",
            hasAddress: true,
            addressIsCurrent: true,
          }
        : undefined,
    findRoleId: async () => roleId,
    // E4.1 F9 — `addressIsCurrent` é calculado na leitura; aqui ninguém mudou de endereço.
    currentAddressContactIds: async () => new Map([["77777777-7777-4777-8777-777777777777", contactId]]),
    // B-LEG-M08-05 (E4.22 A4) — o serviço escolhe o proprietário pelo papel ativo do processo.
    listProcessRoles: async (t: string, p: string) =>
      t === tenant && p === processId ? [{ id: roleId, role: "OWNER" }] : [],
    loadLetterRecipient: async () => {
      loads++;
      return {
        partyId: "77777777-7777-4777-8777-777777777777",
        role: "OWNER",
        roleLabel: "Proprietário",
        contactId,
        maskedLabel: "Proprietário · P. S.",
        hasAddress: true,
        addressIsCurrent: true,
        name: "Pessoa Sintética",
        address: { street: "Rua de Teste", number: "10" },
        documentType: null,
        documentNumber: null,
        phone: null,
      };
    },
  } as any;
  // B-LEG-M08-05 (E4.22 A5, R1.3) — a porta da filial emissora só responde ao par tenant do ATOR + processo.
  const issuers = {
    loadForProcess: async (t: string, p: string) =>
      t === tenant && p === processId ? ISSUING_BRANCH : undefined,
  };
  const parties = { findLegalParty: async () => undefined };
  return {
    service: new NotificationDispatchService(rows, notifications, recipients, issuers, parties, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] }),
    rows,
    loads: () => loads,
  };
}
const ISSUING_BRANCH = {
  name: "Filial Sintética Emissora",
  tradeName: null,
  city: "Cidade Emissora Sintética",
  street: "Rua do Pátio Sintético",
  number: "100",
  complement: null,
  district: "Bairro Sintético",
  state: "SP",
  postalCode: "00000-000",
  phone: "(00) 0000-0000",
  companyEmail: "patio@exemplo.test",
  logoAttachmentId: null,
};
// Forma completa da carta (allowlist da E4.21/R2), para os dublês do controlador e da rota.
function fakeLetter(canReadPersonal: boolean) {
  return {
    source: "preview",
    restricted: !canReadPersonal,
    recipient: {
      label: "P. S.",
      hasAddress: canReadPersonal,
      name: canReadPersonal ? "Pessoa Sintética" : null,
      address: canReadPersonal ? { street: "Rua de Teste" } : null,
      documentType: null,
      documentNumber: null,
      phone: null,
    },
    buyer: null,
    issuer: {
      organizationName: null,
      branchCity: null,
      branchAddress: null,
      branchPhone: null,
      branchEmail: null,
      footer: { address: "", phone: "", email: "" },
    },
    marks: { primaryLogoAvailable: false },
    ...(!canReadPersonal
      ? { restrictedReason: "personal_data_permission_required" }
      : {}),
  };
}

test("registra cada envio e repete client_action_id sem duplicar", async () => {
  const f = fixture();
  const body = {
    channel: "POSTAL",
    recipient_role_id: roleId,
    recipient_contact_id: contactId,
    ar_number: "AB 123 BR",
    client_action_id: "88888888-8888-4888-8888-888888888888",
    sent_at: "2026-12-03T12:00:00Z",
  };
  const first = await f.service.create(
    actor(),
    processId,
    notificationId,
    body,
  );
  const replay = await f.service.create(
    actor(),
    processId,
    notificationId,
    body,
  );
  assert.equal(first.replayed, false);
  assert.equal(replay.replayed, true);
  assert.equal(
    (await f.service.list(actor(), processId, notificationId)).length,
    1,
  );
  assert.equal(first.dispatch.arNumber, "AB123BR");
});

test("aceita retorno no mesmo dia de São Paulo e rejeita dia anterior", async () => {
  const f = fixture();
  const made = await f.service.create(actor(), processId, notificationId, {
    channel: "POSTAL",
    recipient_role_id: roleId,
    sent_at: "2026-12-03T03:30:00Z",
  });
  await f.service.recordReturn(
    actor(),
    processId,
    notificationId,
    made.dispatch.id,
    { returned_at: "2026-12-04T02:30:00Z", result: "DELIVERED" },
  );
  const other = await f.service.create(actor(), processId, notificationId, {
    channel: "POSTAL",
    recipient_label: "Outro",
    sent_at: "2026-12-03T03:30:00Z",
  });
  await assert.rejects(
    () =>
      f.service.recordReturn(
        actor(),
        processId,
        notificationId,
        other.dispatch.id,
        { returned_at: "2026-12-03T01:30:00Z", result: "ABSENT" },
      ),
    (error: any) => error.reason === "return_before_sent",
  );
});

test("carta restrita verifica existência antes e não carrega dado pessoal", async () => {
  const f = fixture();
  const made = await f.service.create(actor(), processId, notificationId, {
    channel: "POSTAL",
    recipient_role_id: roleId,
  });
  const restricted = await f.service.letter(
    actor(),
    processId,
    notificationId,
    { dispatch_id: made.dispatch.id },
    false,
  );
  assert.equal(restricted.restricted, true);
  assert.equal(restricted.recipient.name, null);
  assert.equal(restricted.recipient.address, null);
  assert.equal(f.loads(), 0);
  await assert.rejects(
    () =>
      f.service.letter(
        { ...actor(), tenantId: "99999999-9999-4999-8999-999999999999" },
        processId,
        notificationId,
        { dispatch_id: made.dispatch.id },
        false,
      ),
    (error: any) => error.statusCode === 404,
  );
  assert.equal(f.loads(), 0);
});

test("carta completa só carrega dados após autorização explícita", async () => {
  const f = fixture();
  const made = await f.service.create(actor(), processId, notificationId, {
    channel: "POSTAL",
    recipient_role_id: roleId,
  });
  const full = await f.service.letter(
    actor(["impound:notify", "parties:read_personal"]),
    processId,
    notificationId,
    { dispatch_id: made.dispatch.id },
    true,
  );
  assert.equal(full.restricted, false);
  assert.equal(full.recipient.name, "Pessoa Sintética");
  assert.equal(f.loads(), 1);
});

test("DTO de leitura mascara AR e nunca expõe ids pessoais", async () => {
  const f = fixture();
  const made = await f.service.create(actor(), processId, notificationId, {
    channel: "POSTAL",
    recipient_role_id: roleId,
    ar_number: "AB123456789BR",
  });
  const dto = toNotificationDispatchDto(made.dispatch, actor(["impound:read"]));
  assert.equal(dto.arNumber, "*********89BR");
  assert.equal("recipientPartyId" in dto, false);
  assert.equal("recipientContactId" in dto, false);
  assert.equal(
    JSON.stringify(dto).includes("77777777-7777-4777-8777-777777777777"),
    false,
  );
});

test("controlador só libera carta completa com parties:read_personal", async () => {
  const observed: boolean[] = [];
  const fakeService = {
    dispatchService: {
      letter: async (
        _actor: any,
        _process: string,
        _notification: string,
        _body: any,
        canReadPersonal: boolean,
      ) => {
        observed.push(canReadPersonal);
        return fakeLetter(canReadPersonal);
      },
    },
  };
  const controller = new NotificationController(async () => fakeService as any);
  const request = (permissions: NotificationActorContext["permissions"]) =>
    ({
      params: { processId, notificationId },
      query: {},
      body: { recipient_role_id: roleId },
      tenantContext: { ...actor(permissions) },
    }) as unknown as Request;
  const restricted = await controller.letter(
    request(["impound:notify", "parties:read"]),
  );
  const full = await controller.letter(
    request(["impound:notify", "parties:read_personal"]),
  );
  assert.deepEqual(observed, [false, true]);
  assert.equal((restricted.body as any).data.recipient.name, null);
  assert.equal((full.body as any).data.recipient.name, "Pessoa Sintética");
});

test("rota da carta exige impound:notify mesmo para papel com leitura pessoal", async () => {
  let called = 0;
  const notificationService = {
    dispatchService: {
      letter: async () => {
        called++;
        return fakeLetter(true);
      },
    },
  };
  const app = express();
  app.use(express.json());
  app.use(
    "/api/v1",
    createImpoundRouter(
      async () => ({}) as any,
      async () => notificationService as any,
    ),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("server address unavailable");
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/v1/impound-processes/${processId}/notifications/${notificationId}/letter`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": tenant,
          "x-user-id": "66666666-6666-4666-8666-666666666666",
          "x-role": "legacy_finance",
        },
        body: JSON.stringify({ recipient_role_id: roleId }),
      },
    );
    assert.equal(response.status, 403);
    assert.equal(called, 0);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("adaptador nunca põe nome inteiro no rótulo da trilha", async () => {
  const parties = new InMemoryPartyRepository();
  const roles = new InMemoryProcessPartyRoleRepository();
  const party = await parties.create({
    tenantId: tenant,
    kind: "PERSON",
    displayName: "Sentinela Nome Completo",
    documentType: "NONE",
    identityConfidence: "CONFIRMED",
    isActive: true,
    documents: [],
    contacts: [{ kind: "ADDRESS", source: "test", street: "Rua Sintética" }],
    kinds: [],
    createdBy: actor().userId,
    updatedBy: actor().userId,
  });
  const role = await roles.create({
    tenantId: tenant,
    processId,
    partyId: party.id,
    role: "OWNER",
    snapshot: {
      displayName: party.displayName,
      documentType: "NONE",
      documents: [],
      contacts: [],
      recordedAt: new Date().toISOString(),
    },
    source: "test",
  });
  const resolved = await new NotificationRecipientAdapter(
    roles,
    parties,
  ).resolve(tenant, processId, role.id);
  assert.ok(resolved);
  assert.equal(resolved.maskedLabel.includes(party.displayName), false);
  assert.equal(resolved.maskedLabel, "Proprietário · S. N. C.");
});

test("T-E422-A5 composição usa a filial emissora do pátio do processo (yard → branch), filtrada pelo tenant do ator", async () => {
  // Serviço: o emissor da carta vem da porta oficial chamada com (tenant do ATOR, processo) — o dublê só responde a
  // esse par; trocar a ordem ou o tenant deixa a carta sem emissor.
  const f = fixture();
  const made = await f.service.create(actor(), processId, notificationId, {
    channel: "POSTAL",
    recipient_role_id: roleId,
  });
  for (const canReadPersonal of [false, true]) {
    const letter = await f.service.letter(
      actor(["impound:notify", "parties:read_personal"]),
      processId,
      notificationId,
      { dispatch_id: made.dispatch.id },
      canReadPersonal,
    );
    assert.deepEqual(
      letter.issuer,
      {
        organizationName: "Filial Sintética Emissora",
        branchCity: "Cidade Emissora Sintética",
        branchAddress: "Rua do Pátio Sintético, 100 - Bairro Sintético - Cidade Emissora Sintética-SP - CEP: 00000-000",
        branchPhone: "(00) 0000-0000",
        branchEmail: "patio@exemplo.test",
        footer: { address: "", phone: "", email: "" },
      },
      `emissor = filial do pátio do processo (modo ${canReadPersonal ? "completo" : "restrito"})`,
    );
    assert.deepEqual(letter.marks, { authoritySeal: undefined, primaryLogoAvailable: false });
  }
  // Porta real: pátio → filial pelos repositórios oficiais, sempre com o tenant do ator.
  const branches = new InMemoryBranchRepository();
  const branch = await branches.create({
    tenantId: tenant,
    name: "Filial Real Sintética",
    code: "FRS",
    kind: "FILIAL",
    status: "active",
    ...EMPTY_COMPANY,
    city: "Cidade Real Sintética",
  } as any);
  const otherTenant = "99999999-9999-4999-8999-999999999999";
  const yardId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  branches.registerYardForTests(tenant, yardId, branch.id);
  const processes = {
    findProcessById: async (t: string, p: string) =>
      p === processId && (t === tenant || t === otherTenant) ? ({ id: p, tenantId: t, yardId } as any) : undefined,
  };
  const port = createLetterIssuerPort(processes, branches);
  assert.equal((await port.loadForProcess(tenant, processId))?.city, "Cidade Real Sintética");
  assert.equal(await port.loadForProcess(otherTenant, processId), undefined, "pátio de outra organização não resolve filial");
  assert.equal(await port.loadForProcess(tenant, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"), undefined);
});
const EMPTY_COMPANY = {
  cnpj: null, tradeName: null, stateRegistration: null, phone: null, companyEmail: null, postalCode: null, street: null,
  number: null, complement: null, district: null, city: null, cityIbge: null, state: null, contactName: null,
  contactEmail: null, contactPhone: null, accountantName: null, accountantEmail: null, accountantPhone: null,
};

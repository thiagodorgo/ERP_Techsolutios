// B-LEG-M08-05 (Emenda 4, E4.6) — os envios de notificação PELA ROTA, em memória. O par no banco vive em
// `tests/b-leg-m08-05-notification-dispatch-db.test.ts`. Cada caso começa pelo identificador do plano.
// Sem sleep, retry nem skip. Todo dado pessoal é sintético.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import {
  getMemoryNotificationRepositoryForTests,
  resetNotificationRuntimeForTests,
} from "../src/modules/impound/impound.notifications.service.js";
import type { ProcessNotification } from "../src/modules/impound/impound.notifications.types.js";
import { createImpoundRouter } from "../src/modules/impound/impound.routes.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryPartyRepositoryForTests } from "../src/modules/parties/party.service.js";
import { getMemoryProcessPartyRoleRepositoryForTests } from "../src/modules/parties/process-party.service.js";

const MS_PER_DAY = 86_400_000;

const app = express();
app.use(express.json());
app.use("/api/v1", createImpoundRouter());
const server = app.listen(0, "127.0.0.1");
const listening = new Promise<void>((resolve) => server.once("listening", () => resolve()));
after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

type Headers = Record<string, string>;
type Reply = { status: number; json: any; reason: string; text: string };

async function call(method: string, urlPath: string, headers: Headers, body?: unknown): Promise<Reply> {
  await listening;
  const { port } = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}/api/v1${urlPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json: any;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: response.status, json, reason: json?.error?.reason ?? json?.reason ?? "", text };
}

// Ator do modo memória (cabeçalhos do contrato local). `permissions` troca o conjunto do papel por uma lista exata.
function headersFor(tenantId: string, userId: string, options: { role?: string; permissions?: readonly string[] } = {}): Headers {
  const headers: Headers = {
    "content-type": "application/json",
    "x-tenant-id": tenantId,
    "x-user-id": userId,
    "x-role": options.role ?? "tenant_admin",
  };
  if (options.permissions) headers["x-permissions"] = options.permissions.join(",");
  return headers;
}

// Processo em RECEPÇÃO (cadeia válida) no repositório de memória do impound.
async function makeProcess(tenantId: string, plate?: string): Promise<string> {
  const impound = getMemoryImpoundRepositoryForTests();
  const t0 = new Date(Date.now() - 40 * MS_PER_DAY);
  const process = await impound.openFromRemovalAtomic({
    tenantId,
    serviceOrderId: randomUUID(),
    profileId: randomUUID(),
    originAuthority: "Autoridade Sintética",
    unidentifiedReason: "Aguardando vistoria de recepção",
    completedAt: t0,
    actorId: undefined,
    ...(plate ? { vehiclePlate: plate } : {}),
  } as Parameters<typeof impound.openFromRemovalAtomic>[0]);
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: t0, actorId: undefined },
  });
  return process.id;
}

// Pessoa sintética com endereço vigente e papel ativo no processo.
async function makePerson(
  tenantId: string,
  processId: string,
  userId: string,
  role: "OWNER" | "BUYER" | "DRIVER" = "OWNER",
  name = "Pessoa Sintetica Rota",
  street = "Rua Sintetica Antiga",
): Promise<{ roleId: string; partyId: string }> {
  const party = await getMemoryPartyRepositoryForTests().create({
    tenantId,
    kind: "PERSON",
    displayName: name,
    documentType: "NONE",
    identityConfidence: "CONFIRMED",
    isActive: true,
    documents: [],
    contacts: [{ kind: "ADDRESS", source: "test", street, city: "Cidade X", state: "SP" }],
    kinds: [],
    createdBy: userId,
    updatedBy: userId,
  });
  const created = await getMemoryProcessPartyRoleRepositoryForTests().create({
    tenantId,
    processId,
    partyId: party.id,
    role,
    snapshot: { displayName: party.displayName, documentType: "NONE", documents: [], contacts: [], recordedAt: new Date().toISOString() },
    source: "test",
  });
  return { roleId: created.id, partyId: party.id };
}

async function dueNotification(
  tenantId: string,
  processId: string,
  kind: ProcessNotification["kind"] = "OWNER_INITIAL",
): Promise<ProcessNotification> {
  const result = await getMemoryNotificationRepositoryForTests().markDue({
    tenantId,
    processId,
    kind,
    dueAt: new Date(Date.now() - 3 * MS_PER_DAY),
    occurredAt: new Date(Date.now() - 3 * MS_PER_DAY),
  });
  assert.ok(result.created && result.notification);
  return result.notification;
}

function reset(): void {
  resetImpoundRuntimeForTests();
  resetNotificationRuntimeForTests();
}

const base = (processId: string, notificationId: string) => `/impound-processes/${processId}/notifications/${notificationId}`;
const itemsOf = (reply: Reply): any[] => reply.json?.items ?? reply.json?.data?.items ?? reply.json?.data ?? [];
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

// ── T-U14 — falha no evento da cadeia: a escrita não fica (E4.3; E4.14, C2-1) ───────────────────────────────
test("T-U14 falha injetada no appendEvent da memória, pela rota: novo envio, retorno e anulação não deixam linha nem evento; sem a falha, a mesma chamada passa", async () => {
  reset();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const headers = headersFor(tenantId, userId);
  const impound = getMemoryImpoundRepositoryForTests();
  const processId = await makeProcess(tenantId);
  const owner = await makePerson(tenantId, processId, userId);
  const notification = await dueNotification(tenantId, processId);
  const root = base(processId, notification.id);
  const issued = await call("POST", `${root}/issue`, headers, { channel: "POSTAL", recipient_role_id: owner.roleId, issued_at: hoursAgo(48) });
  assert.equal(issued.status, 200, issued.text);

  // Dublê do `appendEvent`: lança só para o processo marcado e só enquanto armado.
  const original = impound.appendEvent.bind(impound);
  let armed = false;
  let thrown = 0;
  impound.appendEvent = (async (input: Parameters<typeof original>[0]) => {
    if (armed && input.processId === processId) {
      thrown += 1;
      throw new Error("m0805_injected_append_failure");
    }
    return original(input);
  }) as typeof impound.appendEvent;

  const picture = async () => ({
    rows: itemsOf(await call("GET", `${root}/dispatches`, headers)),
    events: (await impound.listEvents(tenantId, processId)).map((event) => [event.seq, event.type, JSON.stringify(event.payload)]),
    head: (await impound.findProcessById(tenantId, processId))?.custodySeqHead,
  });

  try {
    const steps: ReadonlyArray<{ name: string; event: string; ok: number; run: () => Promise<Reply> }> = [
      {
        name: "novo envio",
        event: "dispatched",
        ok: 201,
        run: () => call("POST", `${root}/dispatches`, headers, { channel: "POSTAL", recipient_label: "Credor Sintetico", sent_at: hoursAgo(24) }),
      },
      {
        name: "retorno",
        event: "returned",
        ok: 200,
        run: async () => {
          const first = (await picture()).rows.find((row) => row.sequence === 1);
          return call("POST", `${root}/dispatches/${first.id}/return`, headers, { returned_at: hoursAgo(12), result: "ABSENT" });
        },
      },
      {
        name: "anulação",
        event: "dispatch_voided",
        ok: 200,
        run: async () => {
          const second = (await picture()).rows.find((row) => row.sequence === 2);
          return call("POST", `${root}/dispatches/${second.id}/void`, headers, { reason: "Registro duplicado" });
        },
      },
    ];
    for (const step of steps) {
      const before = await picture();
      armed = true;
      const before_thrown = thrown;
      const failed = await step.run();
      armed = false;
      assert.equal(thrown, before_thrown + 1, `${step.name}: a falha injetada foi alcançada`);
      // O tratador de rotas do sistema responde erro não classificado como 400 `invalid_request` (medido); o que
      // este caso trava é: a resposta é de erro e nada ficou gravado.
      assert.ok(failed.status >= 400, `${step.name}: a rota responde erro (veio ${failed.status})`);
      assert.deepEqual(await picture(), before, `${step.name}: linhas, campos, eventos e cabeça iguais aos de antes`);
      // Controle positivo: sem a falha, a mesma chamada passa e grava exatamente 1 evento.
      const passed = await step.run();
      assert.equal(passed.status, step.ok, `${step.name} sem a falha: ${passed.text}`);
      const after = await picture();
      assert.equal(after.events.length, before.events.length + 1, `${step.name}: exatamente 1 evento novo`);
      assert.equal(JSON.parse(after.events.at(-1)![2]).event, step.event);
      assert.notDeepEqual(after.rows, before.rows, `${step.name}: a linha mudou`);
    }
  } finally {
    impound.appendEvent = original as typeof impound.appendEvent;
  }
});

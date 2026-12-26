import assert from "node:assert/strict";
import test from "node:test";
import { createRemovalTriageNotice } from "../src/modules/authority/authority-removal-triage.notice.js";

test("aviso neutro traz a placa do pedido e não revela órgão, unidade nem endereço de outro pátio", async () => {
  let notices: any[] = [];
  const send = createRemovalTriageNotice({
    readAudience: async () => ({ authorityName: "Órgão", unitName: "Unidade", recipientUserIds: ["operador"], contentReaderIds: new Set(), principalReaderIds: new Set(["operador"]) }),
    notifications: async () => ({ createManyNotifications: async (items: any) => { notices = items; return [] as any; } }),
  });
  await send({ kind: "joined", tenantId: "org", credentialId: "cred", callId: "pedido", plate: "ABC1D23", address: "RUA-B, 99", yardIds: ["a", "b"], contentYardId: "b", occurredAt: new Date() });
  assert.equal(notices.length, 1);
  assert.match(notices[0].message, /ABC1D23/);
  assert.doesNotMatch(JSON.stringify(notices[0]), /Órgão|Unidade|RUA-B/);
});

test("informações diferentes no mesmo milissegundo geram chaves diferentes", async () => {
  const keys: string[] = [];
  const send = createRemovalTriageNotice({
    readAudience: async () => ({ authorityName: null, unitName: null, recipientUserIds: ["operador"], contentReaderIds: new Set(["operador"]), principalReaderIds: new Set(["operador"]) }),
    notifications: async () => ({ createManyNotifications: async (items: any) => { keys.push(items[0].idempotencyKey); return [] as any; } }),
  });
  const event = { kind: "joined" as const, tenantId: "org", credentialId: "cred", callId: "pedido", yardIds: ["a"], contentYardId: "a", occurredAt: new Date("2026-01-01T00:00:00Z") };
  await send(event);
  await send(event);
  assert.notEqual(keys[0], keys[1]);
});

test("aviso de conteúdo acessível não expõe pedido principal de outro pátio", async () => {
  let notices: any[] = [];
  const send = createRemovalTriageNotice({
    readAudience: async () => ({ authorityName: null, unitName: null, recipientUserIds: ["operador"], contentReaderIds: new Set(["operador"]), principalReaderIds: new Set<string>() }),
    notifications: async () => ({ createManyNotifications: async (items: any) => { notices = items; return [] as any; } }),
  });
  await send({ kind: "joined", tenantId: "org", credentialId: "cred", callId: "pedido-secreto", yardIds: ["a", "b"], contentYardId: "b", occurredAt: new Date() });
  assert.equal(notices.length, 1);
  assert.equal(notices[0].sourceId, undefined);
  assert.equal(notices[0].actionUrl, undefined);
  assert.doesNotMatch(notices[0].message, /Abra o pedido/);
});

test("quem alcança o pedido recebe a referência dele, e o pátio do conteúdo fica gravado para a leitura conferir", async () => {
  let notices: any[] = [];
  const send = createRemovalTriageNotice({
    readAudience: async () => ({ authorityName: null, unitName: null, recipientUserIds: ["operador"], contentReaderIds: new Set<string>(), principalReaderIds: new Set(["operador"]) }),
    notifications: async () => ({ createManyNotifications: async (items: any) => { notices = items; return [] as any; } }),
  });
  await send({ kind: "joined", tenantId: "org", credentialId: "cred", callId: "pedido", yardIds: ["a", "b"], contentYardId: "b", occurredAt: new Date() });
  assert.equal(notices[0].sourceId, "pedido");
  assert.equal(notices[0].actionUrl, undefined);
  assert.deepEqual(notices[0].metadata, { removalContentYardId: "b" });
});

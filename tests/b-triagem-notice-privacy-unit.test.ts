import assert from "node:assert/strict";
import test from "node:test";
import { createRemovalTriageNotice } from "../src/modules/authority/authority-removal-triage.notice.js";

test("aviso neutro não revela placa de conteúdo de outro pátio", async () => {
  let notices: any[] = [];
  const send = createRemovalTriageNotice({
    readAudience: async () => ({ authorityName: "Órgão", unitName: "Unidade", recipientUserIds: ["operador"], contentReaderIds: new Set(), principalReaderIds: new Set(["operador"]) }),
    notifications: async () => ({ createManyNotifications: async (items: any) => { notices = items; return [] as any; } }),
  });
  await send({ kind: "joined", tenantId: "org", credentialId: "cred", callId: "pedido", plate: "ABC1D23", yardIds: ["a", "b"], contentYardId: "b", occurredAt: new Date() });
  assert.equal(notices.length, 1);
  assert.doesNotMatch(notices[0].message, /ABC1D23/);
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

test("aviso sem acesso ao conteúdo não entrega identificador nem link", async () => {
  let notices: any[] = [];
  const send = createRemovalTriageNotice({
    readAudience: async () => ({ authorityName: null, unitName: null, recipientUserIds: ["operador"], contentReaderIds: new Set<string>(), principalReaderIds: new Set(["operador"]) }),
    notifications: async () => ({ createManyNotifications: async (items: any) => { notices = items; return [] as any; } }),
  });
  await send({ kind: "joined", tenantId: "org", credentialId: "cred", callId: "pedido", yardIds: ["a", "b"], contentYardId: "b", occurredAt: new Date() });
  assert.equal(notices[0].sourceId, undefined);
  assert.equal(notices[0].actionUrl, undefined);
  assert.deepEqual(notices[0].metadata, {});
});

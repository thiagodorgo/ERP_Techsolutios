import assert from "node:assert/strict";
import test from "node:test";
import { createRemovalTriageNotice } from "../src/modules/authority/authority-removal-triage.notice.js";

test("aviso neutro não revela placa de conteúdo de outro pátio", async () => {
  let notices: any[] = [];
  const send = createRemovalTriageNotice({
    readAudience: async () => ({ authorityName: "Órgão", unitName: "Unidade", recipientUserIds: ["operador"], contentReaderIds: new Set() }),
    notifications: async () => ({ createManyNotifications: async (items: any) => { notices = items; return [] as any; } }),
  });
  await send({ kind: "joined", tenantId: "org", credentialId: "cred", callId: "pedido", plate: "ABC1D23", yardIds: ["a", "b"], contentYardId: "b", occurredAt: new Date() });
  assert.equal(notices.length, 1);
  assert.doesNotMatch(notices[0].message, /ABC1D23/);
});

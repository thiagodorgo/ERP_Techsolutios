import assert from "node:assert/strict";
import test from "node:test";
import { createDefaultAttachmentEntityResolver } from "../src/modules/attachments/attachment-entity-resolver.js";
import { YardCashSessionService } from "../src/modules/financial-cash-sessions/yard-cash-session.service.js";

const actor = { tenantId: "tenant", userId: "user", roles: [], permissions: [] } as const;
const id = "9a1a2a3a-1111-4111-8111-111111111111";
const session = { id, tenantId: "tenant", yardId: "yard", accountId: "account", status: "open" as const, openingAmountCents: 0n, openedBy: "user", openedAt: new Date() };
function setup(options: { exists?: boolean; access?: boolean; closed?: boolean } = {}) {
  const calls: string[] = [];
  const ctx = {
    findSessionWithYard: async (tenant: string, key: string) => {
      calls.push(`find:${tenant}:${key}`);
      return options.exists === false ? undefined : { session: { ...session, status: options.closed ? "closed" : "open", ...(options.closed ? { closedAt: new Date() } : {}) } };
    },
    canAccessYard: async (tenant: string, user: string, yard: string) => { calls.push(`access:${tenant}:${user}:${yard}`); return options.access !== false; },
  };
  const uow = { run: async (_tenant: string, work: (tx: typeof ctx) => Promise<unknown>) => work(ctx) };
  return { service: new YardCashSessionService(uow as never, {} as never), calls };
}

test("resolver registra sessão com os dois portões existentes do balcão", () => {
  const descriptor = createDefaultAttachmentEntityResolver().descriptorFor("financial_cash_session");
  assert.ok(descriptor);
  assert.equal(descriptor.permRead, "charging:settle");
  assert.equal(descriptor.permCreate, "charging:settle");
  assert.equal(descriptor.permUpdate, "charging:settle");
  assert.deepEqual(descriptor.additionalReadPermissions, ["screen:impound_settlement"]);
  assert.deepEqual(descriptor.additionalWritePermissions, ["screen:impound_settlement"]);
  assert.ok(descriptor.assertWritable);
});

test("alvo de anexo usa pátio do caixa e só autoriza upload em caixa aberto", async () => {
  const { service, calls } = setup();
  assert.deepEqual(await service.attachmentTarget(actor, id, true), { id });
  assert.deepEqual(calls, [`find:tenant:${id}`, "access:tenant:user:yard"]);
  const closed = setup({ closed: true }).service;
  assert.deepEqual(await closed.attachmentTarget(actor, id, false), { id });
  await assert.rejects(closed.attachmentTarget(actor, id, true), (e: unknown) => (e as { statusCode?: number; reason?: string }).statusCode === 409 && (e as { reason?: string }).reason === "cash_session_closed");
});

test("alvo de anexo não distingue caixa ausente de pátio fora do alcance", async () => {
  for (const options of [{ exists: false }, { access: false }]) {
    await assert.rejects(setup(options).service.attachmentTarget(actor, id, true), (e: unknown) => (e as { statusCode?: number; reason?: string }).statusCode === 404 && (e as { reason?: string }).reason === "cash_session_not_found");
  }
});

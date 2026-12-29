import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { RlsPrismaPayoutRepository } from "../src/modules/payouts/payout-prisma.repository.js";

function harness(fail: "none" | "audit" | "commit" = "none") {
  const persisted: { recipients: Record<string, unknown>[]; audits: Record<string, unknown>[] } = { recipients: [], audits: [] };
  const txClient = {
    async $transaction(work: (tx: unknown) => Promise<unknown>) {
      const recipients: Record<string, unknown>[] = [];
      const audits: Record<string, unknown>[] = [];
      const tx = {
        async $executeRaw() { return 1; },
        payoutRecipient: { async create({ data }: { data: Record<string, unknown> }) {
          const row = { ...data, id: randomUUID(), account_confirmed_at: null };
          recipients.push(row);
          return row;
        } },
        auditLog: { async create({ data }: { data: Record<string, unknown> }) {
          if (fail === "audit") throw new Error("audit failure");
          audits.push(data);
          return data;
        } },
      };
      const result = await work(tx);
      if (fail === "commit") throw new Error("commit failure");
      persisted.recipients.push(...recipients);
      persisted.audits.push(...audits);
      return result;
    },
  };
  return { repository: new RlsPrismaPayoutRepository(txClient as never), persisted };
}

const input = () => ({ tenantId: randomUUID(), yardId: randomUUID(), actorId: randomUUID(),
  displayName: "Recebedor sintético", paymentAccountRef: "secret-synthetic", occurredAt: new Date("2026-01-01T00:00:00Z") });

test("T-12: criação de recebedor audita dados permitidos na mesma transação", async () => {
  const { repository, persisted } = harness();
  const record = input();
  const recipient = await repository.createRecipient(record);
  assert.equal(persisted.recipients.length, 1);
  assert.equal(persisted.audits.length, 1);
  assert.deepEqual(persisted.audits[0], {
    tenant_id: record.tenantId, actor_user_id: record.actorId, action: "payout_recipient.create",
    entity: "payout_recipient", entity_id: recipient.id,
    metadata: { before: null, after: { status: "PENDING_ACCOUNT", account_confirmed: false }, reason: null, outcome: "success" },
  });
  assert.equal(JSON.stringify(persisted.audits).includes("secret-synthetic"), false);
});

test("T-12: erro de auditoria reverte cadastro de recebedor", async () => {
  const { repository, persisted } = harness("audit");
  await assert.rejects(repository.createRecipient(input()), /audit failure/);
  assert.deepEqual(persisted, { recipients: [], audits: [] });
});

test("T-12: erro após auditoria reverte cadastro e auditoria", async () => {
  const { repository, persisted } = harness("commit");
  await assert.rejects(repository.createRecipient(input()), /commit failure/);
  assert.deepEqual(persisted, { recipients: [], audits: [] });
});

function draftHarness(failAudit = false) {
  const committed: { rules: Record<string, unknown>[]; audits: Record<string, unknown>[] } = { rules: [], audits: [] };
  const client = {
    async $transaction(work: (tx: unknown) => Promise<unknown>) {
      const rules: Record<string, unknown>[] = [];
      const audits: Record<string, unknown>[] = [];
      const tx = {
        async $executeRaw() { return 1; },
        payoutRule: { async create({ data }: { data: Record<string, unknown> }) {
          const row = { ...data, id: randomUUID(), percentage: { toFixed: () => "12.500000" }, profile_id: null,
            supersedes_rule_id: null, confirmed_by: null, confirmed_at: null, effective_from: null, effective_to: null };
          rules.push(row);
          return row;
        } },
        auditLog: { async create({ data }: { data: Record<string, unknown> }) {
          if (failAudit) throw new Error("audit failure");
          audits.push(data);
          return data;
        } },
      };
      const result = await work(tx);
      committed.rules.push(...rules);
      committed.audits.push(...audits);
      return result;
    },
  };
  return { repository: new RlsPrismaPayoutRepository(client as never), committed };
}

const draftInput = () => ({ tenantId: randomUUID(), yardId: randomUUID(), actorId: randomUUID(),
  recipientId: randomUUID(), scope: "YARD" as const, percentage: "12.500000", reason: "configuração sintética",
  occurredAt: new Date("2026-01-01T00:00:00Z") });

test("T-12: criação de rascunho audita identificador e marcador na mesma transação", async () => {
  const { repository, committed } = draftHarness();
  const record = draftInput();
  const rule = await repository.createDraftRule(record);
  assert.equal(committed.rules.length, 1);
  assert.equal(rule.percentage, "12.500000");
  assert.equal(rule.status, "DRAFT");
  assert.equal(rule.version, 0);
  assert.deepEqual(committed.audits, [{
    tenant_id: record.tenantId, actor_user_id: record.actorId, action: "payout_rule.create",
    entity: "payout_rule", entity_id: rule.id,
    metadata: { hasReason: true },
  }]);
});

test("T-12: erro de auditoria reverte criação do rascunho", async () => {
  const { repository, committed } = draftHarness(true);
  await assert.rejects(repository.createDraftRule(draftInput()), /audit failure/);
  assert.deepEqual(committed, { rules: [], audits: [] });
});

function activationHarness(failAudit = false) {
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const draftId = randomUUID();
  const activeId = randomUUID();
  const actorId = randomUUID();
  const date = new Date("2026-01-01T00:00:00Z");
  const decimal = (value: string) => ({ toFixed: () => value });
  const row = (id: string, status: string, version: number, percentage: string) => ({
    id, tenant_id: tenantId, yard_id: yardId, scope: "YARD", yard_price_sheet_id: null, price_sheet_item_id: null,
    profile_id: null, recipient_id: randomUUID(), percentage: decimal(percentage), status, version, supersedes_rule_id: null,
    reason: "motivo anterior", confirmed_by: null, confirmed_at: null, effective_from: null, effective_to: null,
    created_by: actorId, updated_by: actorId, created_at: date, updated_at: date,
  });
  // Criado na tela, o rascunho traz a vigência; sem ela é histórico e não troca a regra em vigor.
  let committedRules = [{ ...row(draftId, "DRAFT", 0, "12.500000"), effective_from: date as Date | null }, row(activeId, "ACTIVE", 1, "10.000000")];
  const committedAudits: Record<string, unknown>[] = [];
  const client = {
    async $transaction(work: (tx: unknown) => Promise<unknown>) {
      const rules = committedRules.map((r) => ({ ...r }));
      const audits: Record<string, unknown>[] = [];
      let query = 0;
      const tx = {
        async $executeRaw() { return 1; },
        async $queryRaw() { query++; return query === 1 ? [rules[0]] : [rules[1]]; },
        legacyRecordMap: { async findFirst() { return null; } },
        payoutRule: {
          async update({ where, data }: { where: { id: string }; data: Record<string, unknown> }) {
            const target = rules.find((r) => r.id === where.id);
            assert.ok(target);
            Object.assign(target, data);
            return target;
          },
          async create({ data }: { data: Record<string, unknown> }) {
            const created = { ...row(randomUUID(), "ACTIVE", 2, "12.500000"), ...data } as typeof rules[number];
            rules.push(created);
            return created;
          },
        },
        auditLog: { async create({ data }: { data: Record<string, unknown> }) {
          if (failAudit) throw new Error("audit failure");
          audits.push(data);
          return data;
        } },
      };
      const result = await work(tx);
      committedRules = rules;
      committedAudits.push(...audits);
      return result;
    },
  };
  return { repository: new RlsPrismaPayoutRepository(client as never), tenantId, draftId, actorId, date,
    get rules() { return committedRules; }, audits: committedAudits };
}

test("T-12: ativação audita identificador e marcador na transação", async () => {
  const h = activationHarness();
  const result = await h.repository.activateDraftRule({ tenantId: h.tenantId, draftRuleId: h.draftId,
    actorId: h.actorId, reason: "ativação sintética", now: () => h.date });
  assert.ok(result);
  assert.equal(h.rules[1]?.percentage.toFixed(), "10.000000");
  assert.equal(h.rules[1]?.version, 1);
  assert.equal(result.percentage, "12.500000");
  assert.equal(result.status, "ACTIVE");
  assert.equal(result.version, 2);
  assert.deepEqual(h.audits, [{ tenant_id: h.tenantId, actor_user_id: h.actorId, action: "payout_rule.activate",
    entity: "payout_rule", entity_id: result.id,
    metadata: { hasReason: true } }]);
  assert.deepEqual(h.rules.map((r) => r.status), ["ARCHIVED", "ARCHIVED", "ACTIVE"]);
});

test("T-12: erro de auditoria reverte arquivamento e inserção de versão", async () => {
  const h = activationHarness(true);
  await assert.rejects(h.repository.activateDraftRule({ tenantId: h.tenantId, draftRuleId: h.draftId,
    actorId: h.actorId, reason: "ativação sintética", now: () => h.date }), /audit failure/);
  assert.deepEqual(h.rules.map((r) => r.status), ["DRAFT", "ACTIVE"]);
  assert.equal(h.audits.length, 0);
});

test("T-12: motivo da auditoria omite credenciais e controles", async () => {
  const { repository, committed } = draftHarness();
  const record = { ...draftInput(), reason: "  alteração\npostgres://user:password@localhost/db  " };
  await repository.createDraftRule(record);
  assert.deepEqual(committed.audits[0]?.metadata, { hasReason: true });
  assert.equal(JSON.stringify(committed.audits).includes("postgres://"), false);
  assert.equal(JSON.stringify(committed.audits).includes("password"), false);
});

function confirmHarness(failAudit = false) {
  const tenantId = randomUUID(), yardId = randomUUID(), recipientId = randomUUID(), actorId = randomUUID();
  const date = new Date("2026-01-01T00:00:00Z");
  let committed = { id: recipientId, tenant_id: tenantId, yard_id: yardId, kind: "YARD", display_name: "Recebedor", status: "PENDING_ACCOUNT",
    payment_account_ref: "conta-sintetica", account_confirmed_at: null as Date | null, created_by: actorId, updated_by: actorId, created_at: date, updated_at: date };
  const audits: Record<string, unknown>[] = [];
  const client = { async $transaction(work: (tx: unknown) => Promise<unknown>) {
    const row = { ...committed }; const pending: Record<string, unknown>[] = [];
    const tx = { async $executeRaw() { return 1; }, payoutRecipient: {
      async findFirst() { return { ...row }; },
      async updateMany({ data }: { data: Record<string, unknown> }) { Object.assign(row, data); return { count: 1 }; },
    }, auditLog: { async create({ data }: { data: Record<string, unknown> }) { if (failAudit) throw new Error("audit failure"); pending.push(data); return data; } } };
    const result = await work(tx); committed = row; audits.push(...pending); return result;
  } };
  return { repository: new RlsPrismaPayoutRepository(client as never), tenantId, yardId, recipientId, actorId, date, audits,
    get row() { return committed; } };
}

test("T-12: confirmação de conta audita apenas estado na mesma transação", async () => {
  const h = confirmHarness();
  const recipient = await h.repository.confirmRecipientAccount(h.tenantId, h.recipientId, "conta-sintetica", h.actorId, h.date, h.yardId);
  assert.equal(recipient?.status, "ACTIVE");
  assert.deepEqual(h.audits, [{ tenant_id: h.tenantId, actor_user_id: h.actorId, action: "payout_recipient.account_confirm",
    entity: "payout_recipient", entity_id: h.recipientId,
    metadata: { before: null, after: { status: "ACTIVE", account_confirmed: true }, reason: null, outcome: "success" } }]);
  assert.equal(JSON.stringify(h.audits).includes("conta-sintetica"), false);
});

test("T-12: falha da auditoria reverte confirmação de conta", async () => {
  const h = confirmHarness(true);
  await assert.rejects(h.repository.confirmRecipientAccount(h.tenantId, h.recipientId, "conta-sintetica", h.actorId, h.date, h.yardId), /audit failure/);
  assert.equal(h.row.status, "PENDING_ACCOUNT");
  assert.equal(h.row.account_confirmed_at, null);
  assert.deepEqual(h.audits, []);
});

test("T-12 segredo: criação guarda motivo só na regra", async () => {
  const { repository, committed } = draftHarness();
  const record = { ...draftInput(), reason: "senha=segredo-sintetico-criacao" };
  const rule = await repository.createDraftRule(record);
  assert.equal(rule.reason, record.reason);
  assert.equal(committed.rules[0]?.reason, record.reason);
  assert.equal(committed.audits[0]?.entity_id, rule.id);
  assert.deepEqual(committed.audits[0]?.metadata, { hasReason: true });
  assert.equal(JSON.stringify(committed.audits).includes(record.reason), false);
});

test("T-12 segredo: ativação guarda motivo só na regra", async () => {
  const h = activationHarness();
  const reason = "senha=segredo-sintetico-ativacao";
  const rule = await h.repository.activateDraftRule({ tenantId: h.tenantId, draftRuleId: h.draftId,
    actorId: h.actorId, reason, now: () => h.date });
  assert.ok(rule);
  assert.equal(rule.reason, reason);
  assert.equal(h.rules.find((row) => row.id === rule.id)?.reason, reason);
  assert.equal(h.audits[0]?.entity_id, rule.id);
  assert.deepEqual(h.audits[0]?.metadata, { hasReason: true });
  assert.equal(JSON.stringify(h.audits).includes(reason), false);
});

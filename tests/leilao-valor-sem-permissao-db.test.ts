import { localDateStr } from "../src/modules/charging/charge.accrual.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";

// B-GRV-LEILAO-VALOR-SEM-PERMISSAO — PostgreSQL real, papel NOSUPERUSER/NOBYPASSRLS, login real e permissões gravadas no
// banco: os três perfis que leem custódia sem ver dinheiro, e o gestor, do arremate ao saldo do proprietário. Banco só
// migrado: tudo nasce aqui. Molde da semeadura: tests/leilao-resultado-diferente-db.test.ts.

const connectionString = process.env.DATABASE_URL;
const MS_PER_DAY = 86_400_000;
const HOUR = 3_600_000;
const WINNER = "Arrematante Sintético";
const BLIND = ["legacy_yard_operator", "legacy_consultation", "legacy_management_consultation"] as const;
const ROLES = ["manager", ...BLIND] as const;
type Role = (typeof ROLES)[number];

if (!connectionString) {
  test("leilao-valor-sem-permissao-db exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  type Org = { tenantId: string; userId: string; profileId: string; yardId: string; sessions: Record<Role, Record<string, string>> };

  let harness: SessaoRealHarness | undefined;
  let mounting: Promise<SessaoRealHarness> | undefined;
  const mounted = () => (mounting ??= montarSessaoReal(connectionString).then((h) => (harness = h)));
  after(async () => {
    await mounting?.catch(() => undefined);
    if (harness) await desmontarSessaoReal(harness);
  });

  // `yardExtra`: o que o Operador de pátio ganha além do catálogo (o de amanhã vê o débito do veículo).
  async function newOrg(label: string, yardExtra: readonly string[] = []): Promise<Org> {
    const h = await mounted();
    const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
    const { tenantId } = await novaOrganizacao(h, label);
    await h.admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], tenantId);
    const sessions = {} as Org["sessions"];
    let managerId = "";
    for (const key of ROLES) {
      const user = await novoUsuario(h, tenantId, `${label}-${key}`, key);
      const role = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key } });
      for (const permissionKey of new Set<string>([...ROLE_PERMISSIONS[key], ...(key === "legacy_yard_operator" ? yardExtra : [])])) {
        const permission = await ensurePermission(h.admin, permissionKey);
        await h.admin.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
      }
      await h.admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.userId, scope_type: "ORGANIZATION", created_by: user.userId, updated_by: user.userId } });
      sessions[key] = { authorization: `Bearer ${(await entrar(h, { tenantId, email: user.email, password: user.password })).accessToken}` };
      if (key === "manager") managerId = user.userId;
    }
    const service = await h.admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } });
    const table = await h.admin.priceTable.create({ data: { tenant_id: tenantId, name: "Tabela", currency: "BRL", status: "published", is_active: true } });
    await h.admin.tariff.create({ data: { tenant_id: tenantId, price_table_id: table.id, service_catalog_id: service.id, name: "Diária", billing_mode: "DAILY", unit_price: "40.00", currency: "BRL", origin: "test", status: "active", is_active: true } });
    const profile = await h.admin.jurisdictionProfile.create({
      data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", required_photo_sets: ["FRONT"], daily_service_catalog_id: service.id },
    });
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(h.admin, tenantId);
    const yard = await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: "Pátio", address: "Rua Sintética, 1", timezone: "America/Sao_Paulo" } });
    return { tenantId, userId: managerId, profileId: profile.id, yardId: yard.id, sessions };
  }

  // Veículo há 90 dias no pátio, com vistoria, remoção e avisos completos, já em lote na rodada 1.
  async function lottedProcess(org: Org): Promise<string> {
    const { admin } = await mounted();
    const { computeEventHash, genesisHash } = await import("../src/modules/impound/impound.hashchain.js");
    const processId = randomUUID();
    const enteredAt = new Date(Date.now() - 90 * MS_PER_DAY - 2 * HOUR);
    const payload = { from: null, to: "IN_REMOVAL" };
    const prevHash = genesisHash(org.tenantId, processId);
    const hash = computeEventHash({ prevHash, seq: 1, type: "STATUS_CHANGE", payload, occurredAt: enteredAt, actorId: null });
    await admin.$executeRaw`
      INSERT INTO impound_processes (id, tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, yard_id, custody_seq_head, custody_hash_head)
      VALUES (${processId}::uuid, ${org.tenantId}::uuid, ${org.profileId}::uuid, 'Autoridade', true, 'Sem placa', 'AUCTION_ELIGIBLE', ${enteredAt}, ${org.yardId}::uuid, 1, ${hash})`;
    const [event] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
      VALUES (${org.tenantId}::uuid, ${processId}::uuid, 1, 'STATUS_CHANGE', ${JSON.stringify(payload)}::jsonb, ${enteredAt}, ${prevHash}, ${hash}) RETURNING id`;
    await admin.$executeRaw`
      INSERT INTO audit_logs (tenant_id, action, entity, entity_id, metadata)
      VALUES (${org.tenantId}::uuid, 'impound.custody_event.appended', 'custody_event', ${event!.id}, ${JSON.stringify({ processId, seq: 1, hash })}::jsonb)`;
    const [inspection] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_intake_inspections (tenant_id, process_id, inspected_at, bodywork_state, paint_state, tires_state, internal_objects, missing_equipment, signature_status, completed_at, completed_by)
      VALUES (${org.tenantId}::uuid, ${processId}::uuid, ${new Date(enteredAt.getTime() + HOUR)}, 'Sem avarias', 'Original', 'Bom', 'nenhum', 'nenhum', 'ABSENT', now(), ${org.userId}::uuid) RETURNING id`;
    await admin.$executeRaw`
      INSERT INTO attachments (tenant_id, entity_type, entity_id, file_url, status, metadata)
      VALUES (${org.tenantId}::uuid, 'impound_intake_inspection', ${inspection!.id}::uuid, 'https://arquivos.invalid/frente.jpg', 'stored', ${JSON.stringify({ set: "FRONT" })}::jsonb)`;
    await admin.$executeRaw`
      INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, settled_at)
      VALUES (${org.tenantId}::uuid, ${processId}::uuid, 'REMOVAL', 1, 150.00, 150.00, null)`;
    for (const kind of ["OWNER_INITIAL", "COMPLEMENTARY_EDICT"]) {
      await admin.$executeRaw`
        INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at, issued_at, channel)
        VALUES (${org.tenantId}::uuid, ${processId}::uuid, ${kind}, 'ISSUED', now(), now(), 'POSTAL')`;
    }
    const auction = await (await import("../src/modules/auction/auction.service.js")).createDefaultAuctionService();
    // Só arranjo; o que se prova entra por login real.
    const who = { tenantId: org.tenantId, userId: org.userId, roles: ["manager"], permissions: ["impound:read", "impound:transition", "auction:manage", "auction:record_result", "auction:appraise"] };
    await auction.registerEdict(who, processId, { round_number: 1, classification: "CONSERVED", edict_reference: "EDITAL-1/2026", published_at: new Date(Date.now() - 30 * MS_PER_DAY).toISOString(), business_days: 15 });
    await auction.setAppraisal(who, processId, { round_number: 1, appraisal_amount: "10000.00", min_bid_amount: "5000.00" });
    await auction.prepareForAuction(who, processId, { round_number: 1 });
    await auction.lotForAuction(who, processId, { round_number: 1 });
    return processId;
  }

  async function eventWith(org: Org, processId: string, auctionOn: string): Promise<string> {
    const { admin } = await mounted();
    const [event] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO auction_events (tenant_id, name, auction_on, status, version, client_action_id, created_by, updated_by)
      VALUES (${org.tenantId}::uuid, 'Leilão Sintético', ${auctionOn}::date, 'DRAFT', 1, gen_random_uuid(), ${org.userId}::uuid, ${org.userId}::uuid) RETURNING id`;
    await admin.$executeRaw`
      INSERT INTO auction_lots (tenant_id, event_id, process_id, status, created_by, updated_by)
      VALUES (${org.tenantId}::uuid, ${event!.id}::uuid, ${processId}::uuid, 'PLANNED', ${org.userId}::uuid, ${org.userId}::uuid)`;
    return event!.id;
  }

  type Body = Record<string, unknown>;
  async function call(org: Org, role: Role, method: "GET" | "POST", path: string, body?: Body): Promise<{ status: number; body: Body; text: string }> {
    const answer = await requestJson((await mounted()).baseUrl, `/api/v1${path}`, { method, headers: org.sessions[role], ...(body ? { body } : {}) });
    return { status: answer.status, body: answer.body as Body, text: JSON.stringify(answer.body) };
  }

  // Todo valor deste cenário é conhecido e não aparece por acaso em data, identificador ou contagem.
  const MONEY = /8761[23][.,]?\d{0,2}|4321\.09|(?:Amount|amount|Claim|residual|Revenue)":/;
  const blind = (answer: { text: string }, label: string) => assert.doesNotMatch(answer.text, MONEY, label);

  for (const [who, yardExtra] of [["o Operador", []], ["o Operador que vê o débito do veículo", ["charging:read"]]] as const) test(`leilão: ${who} registra, liquida e entrega o saldo sem ver valor; o gestor vê tudo`, async () => {
    const { admin, client } = await mounted();
    const [posture] = await client.$queryRaw<unknown[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    const org = await newOrg("leilao-valor", yardExtra);
    const processId = await lottedProcess(org);
    const auctionOn = localDateStr(new Date(), "America/Sao_Paulo");
    const eventId = await eventWith(org, processId, auctionOn);
    const base = `/impound-processes/${processId}/auction`;
    const line = { process_id: processId, outcome: "SOLD", round_number: 1, auction_on: auctionOn, sold_amount: "87612.34", winner_ref: WINNER, sale_note_reference: "NF-SINTETICA-1" };

    // 1. Resultado do evento: executa, grava e não recebe o valor, o tenant nem o arrematante cru.
    const recorded = await call(org, "legacy_yard_operator", "POST", `/auction-events/${eventId}/results`, { results: [line] });
    assert.equal(recorded.status, 207, recorded.text);
    assert.equal((recorded.body.data as Body).applied_count, 1, recorded.text);
    blind(recorded, "resultado do evento");
    const [saved] = await admin.$queryRaw<Array<{ sold: string; debt: string }>>`SELECT sold_amount::text AS sold, debt_snapshot_amount::text AS debt FROM auction_attempts WHERE tenant_id = ${org.tenantId}::uuid AND process_id = ${processId}::uuid`;
    assert.equal(saved!.sold, "87612.34", "gravado por quem não vê");
    const replayed = await call(org, "manager", "POST", `/auction-events/${eventId}/results`, { results: [line] });
    const replayedAttempt = (replayed.body as { data: { rows: Array<{ created: boolean; result: { attempt: Body } }> } }).data.rows[0]!;
    assert.equal(replayedAttempt.created, false);
    assert.deepEqual([replayedAttempt.result.attempt.soldAmount, replayedAttempt.result.attempt.debtSnapshotAmount], [saved!.sold, saved!.debt]);
    for (const answer of [recorded, replayed]) for (const secret of [org.tenantId, "tenantId", "tenant_id", WINNER]) assert.ok(!answer.text.includes(secret), `resultado do evento devolve ${secret}`);

    // 2. As três portas da venda: a repetição e o aviso de valor diferente também não contam o que está gravado.
    const { process_id: _process, outcome: _outcome, ...sale } = line;
    const again = await call(org, "legacy_yard_operator", "POST", `${base}/sale`, sale);
    assert.equal(again.status, 200, again.text);
    blind(again, "venda repetida");
    const wrong = { ...sale, sold_amount: "1.00" };
    const refused = await call(org, "legacy_yard_operator", "POST", `${base}/sale`, wrong);
    assert.equal(refused.status, 409, refused.text);
    assert.match(refused.text, /Mudou: valor/);
    blind(refused, "aviso da venda");
    const refusedLine = await call(org, "legacy_yard_operator", "POST", `/auction-events/${eventId}/results`, { results: [{ ...line, sold_amount: "1.00" }] });
    assert.match(refusedLine.text, /RESULT_DIFFERS.*Mudou: valor/);
    blind(refusedLine, "aviso da lista");
    const file = { file_name: "resultado.csv", content: `outcome,round_number,sold_amount,winner_ref,sale_note_reference,process_id\nSOLD,1,1.00,${WINNER},NF-SINTETICA-1,${processId}\n` };
    for (const label of ["aviso do arquivo", "recibo do arquivo reenviado"]) {
      const imported = await call(org, "legacy_yard_operator", "POST", `/auction-events/${eventId}/result-import`, file);
      assert.match(imported.text, /RESULT_DIFFERS.*Mudou: valor/, label);
      blind(imported, label);
    }
    assert.match((await call(org, "manager", "POST", `${base}/sale`, wrong)).text, /Valor gravado: 87612\.34/, "quem vê dinheiro continua lendo o valor");

    // A planilha com outro valor abriu uma diferença: o pagamento espera (CA-E07) até outra pessoa decidir. O gestor recusa.
    const waiting = await call(org, "manager", "POST", `${base}/close`, { round_number: 1, payment_confirmed: true });
    assert.equal(waiting.status, 409, waiting.text);
    assert.match(waiting.text, /result_difference_pending/);
    const listed = await call(org, "manager", "GET", `/auction-events/${eventId}/result-differences`);
    const pending = (listed.body as { differences: Array<{ id: string }> }).differences;
    assert.equal(pending.length, 1, listed.text);
    const rejected = await call(org, "manager", "POST", `/auction-events/${eventId}/result-differences/decide`, { difference_ids: [pending[0]!.id], decision: "reject", reason: "valor digitado errado na planilha" });
    assert.equal(rejected.status, 200, rejected.text);

    // 3. Liquidação e saldo pelo Operador; o fechamento é de outra pessoa.
    const closed = await call(org, "manager", "POST", `${base}/close`, { round_number: 1, payment_confirmed: true });
    assert.equal(closed.status, 200, closed.text);
    const distributed = await call(org, "legacy_yard_operator", "POST", `${base}/settlement`, { auction_cost: "4321.09" });
    assert.equal(distributed.status, 201, distributed.text);
    blind(distributed, "distribuição");
    const claimed = await call(org, "legacy_yard_operator", "POST", `${base}/settlement/claim-balance`, {});
    assert.equal(claimed.status, 200, claimed.text);
    blind(claimed, "retirada do saldo");
    const revert = await call(org, "legacy_yard_operator", "POST", `${base}/settlement/revert-funset`, {});
    assert.equal(revert.status, 409, "saldo já retirado");
    blind(revert, "reversão recusada");

    // 4. Leituras: o corpo dos três perfis é o do gestor, campo a campo, menos o dinheiro.
    const withoutKeys = (value: unknown, keys: readonly string[]): unknown => Array.isArray(value) ? value.map((item) => withoutKeys(item, keys))
      : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)).map(([key, item]) => [key, withoutKeys(item, keys)])) : value;
    const reads: Array<[string, readonly string[], readonly string[]]> = [
      [base, ["soldAmount"], ["appraisalAmount", "minBidAmount"]],
      [`${base}/settlement`, ["hammerAmount", "auctionCostAmount", "removalStorageClaim", "ownerBalanceAmount", "shortfallAmount", "amount", "claimAmount"], []],
      ["/patios/dashboard/summary", ["auctionRevenue"], []],
    ];
    for (const [path, money, appraisal] of reads) {
      const full = await call(org, "manager", "GET", path);
      assert.equal(full.status, 200, full.text);
      for (const key of money) assert.ok(full.text.includes(`"${key}"`), `o gestor perdeu ${key} em ${path}`);
      assert.match(full.text, /87612\.34|4321\.09/, `o gestor perdeu o valor em ${path}`);
      for (const role of BLIND) {
        const seen = await call(org, role, "GET", path);
        assert.equal(seen.status, 200, `${role} ${path} ${seen.text}`);
        assert.deepEqual(seen.body, withoutKeys(full.body, [...money, ...appraisal]), `${role} ${path}`);
        blind(seen, `${role} ${path}`);
      }
    }
    const [ledger] = await admin.$queryRaw<Array<{ hammer: string; balance: string; total: string; status: string }>>`
      SELECT s.hammer_amount::text AS hammer, s.owner_balance_amount::text AS balance, s.status,
        (SELECT sum(a.amount)::text FROM settlement_allocations a WHERE a.tenant_id = s.tenant_id AND a.settlement_id = s.id) AS total
      FROM settlements s WHERE s.tenant_id = ${org.tenantId}::uuid AND s.process_id = ${processId}::uuid`;
    assert.deepEqual([ledger!.hammer, ledger!.total, ledger!.status], ["87612.34", "87612.34", "BALANCE_CLAIMED"], "o dinheiro gravado não mudou");
    assert.ok((await call(org, "manager", "GET", `${base}/settlement`)).text.includes(`"ownerBalanceAmount":"${ledger!.balance}"`));
  });

  test("leilão: a falta de pagamento registrada pelo Operador também não devolve valor", async () => {
    const org = await newOrg("leilao-valor-falta", ["charging:read"]);
    const processId = await lottedProcess(org);
    const base = `/impound-processes/${processId}/auction`;
    const sold = await call(org, "legacy_yard_operator", "POST", `${base}/sale`, { round_number: 1, auction_on: localDateStr(new Date(), "America/Sao_Paulo"), sold_amount: "87612.34", winner_ref: WINNER, sale_note_reference: "NF-SINTETICA-1" });
    assert.equal(sold.status, 201, sold.text);
    blind(sold, "venda");
    const reading = await call(org, "legacy_yard_operator", "GET", base);
    assert.equal(reading.status, 200, reading.text);
    blind(reading, "leitura para a volta");
    const custodySeq = (reading.body.data as Body).custodySeq;
    const unpaid = await call(org, "legacy_yard_operator", "POST", `${base}/default`, { round_number: 2, custody_seq: custodySeq });
    assert.equal(unpaid.status, 201, unpaid.text);
    blind(unpaid, "falta de pagamento");
    assert.match((await call(org, "manager", "GET", base)).text, /"soldAmount":"87612\.34"/);
  });
}

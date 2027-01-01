import { localDateStr } from "../src/modules/charging/charge.accrual.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";

// B-LEILAO-ENVIO-E-RETORNO (V1, T-E06) — PostgreSQL real, papel NOSUPERUSER/NOBYPASSRLS, login real pelas três portas
// (venda do processo, lista do evento e importação do arquivo): resultado, valor, arrematante ou nota diferentes do que
// está gravado nunca voltam como repetição, e a recusa não grava nada. Banco só migrado: tudo nasce aqui. Molde da
// semeadura: tests/b-grv-leilao-segregacao-db.test.ts.

const connectionString = process.env.DATABASE_URL;
const MS_PER_DAY = 86_400_000;
const HOUR = 3_600_000;
const WINNER = "Arrematante Sintético";
const NOTE = "NF-SINTETICA-1";

if (!connectionString) {
  test("leilao-resultado-diferente-db exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  type Org = { tenantId: string; userId: string; profileId: string; yardId: string; headers: Record<string, string> };
  type Sale = { round_number: number; auction_on?: string; sold_amount?: string; winner_ref?: string; sale_note_reference?: string };
  type Answer = { kind: "nova" | "repetida" | "recusada"; code?: string; changed?: string[]; text: string; file?: string };
  type Door = "venda" | "lista" | "arquivo";

  let harness: SessaoRealHarness | undefined;
  let mounting: Promise<SessaoRealHarness> | undefined;
  const mounted = () => (mounting ??= montarSessaoReal(connectionString).then((h) => (harness = h)));
  after(async () => {
    await mounting?.catch(() => undefined);
    if (harness) await desmontarSessaoReal(harness);
  });

  const sale = (change: Partial<Sale> = {}): Sale => ({ round_number: 1, auction_on: localDateStr(new Date(), "America/Sao_Paulo"), sold_amount: "80000.00", winner_ref: WINNER, sale_note_reference: NOTE, ...change });

  async function newOrg(label: string): Promise<Org> {
    const h = await mounted();
    const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
    const { tenantId } = await novaOrganizacao(h, label);
    await h.admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], tenantId);
    const user = await novoUsuario(h, tenantId, label, "manager");
    const role = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: "manager" } });
    for (const key of new Set(ROLE_PERMISSIONS.manager)) {
      const permission = await ensurePermission(h.admin, key);
      await h.admin.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
    }
    await h.admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.userId, scope_type: "ORGANIZATION", created_by: user.userId, updated_by: user.userId } });
    const service = await h.admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } });
    const table = await h.admin.priceTable.create({ data: { tenant_id: tenantId, name: "Tabela", currency: "BRL", status: "published", is_active: true } });
    await h.admin.tariff.create({ data: { tenant_id: tenantId, price_table_id: table.id, service_catalog_id: service.id, name: "Diária", billing_mode: "DAILY", unit_price: "40.00", currency: "BRL", origin: "test", status: "active", is_active: true } });
    const profile = await h.admin.jurisdictionProfile.create({
      data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", required_photo_sets: ["FRONT"], daily_service_catalog_id: service.id },
    });
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(h.admin, tenantId);
    const yard = await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: "Pátio", address: "Rua Sintética, 1", timezone: "America/Sao_Paulo" } });
    const session = await entrar(h, { tenantId, email: user.email, password: user.password });
    return { tenantId, userId: user.userId, profileId: profile.id, yardId: yard.id, headers: { authorization: `Bearer ${session.accessToken}` } };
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
    const auction = await service();
    const who = actor(org);
    await auction.registerEdict(who, processId, { round_number: 1, classification: "CONSERVED", edict_reference: "EDITAL-1/2026", published_at: new Date(Date.now() - 30 * MS_PER_DAY).toISOString(), business_days: 15 });
    await auction.setAppraisal(who, processId, { round_number: 1, appraisal_amount: "10000.00", min_bid_amount: "5000.00" });
    await auction.prepareForAuction(who, processId, { round_number: 1 });
    await auction.lotForAuction(who, processId, { round_number: 1 });
    return processId;
  }

  async function service() {
    await mounted();
    return (await import("../src/modules/auction/auction.service.js")).createDefaultAuctionService();
  }

  // Só para arranjo e para a corrida; o que se prova pelas portas entra por login real.
  const actor = (org: Org) => ({ tenantId: org.tenantId, userId: org.userId, roles: ["manager"], permissions: ["impound:read", "impound:transition", "auction:manage", "auction:record_result", "auction:appraise", "auction:reclaim"] });

  async function eventWith(org: Org, processId: string): Promise<string> {
    const { admin } = await mounted();
    const [event] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO auction_events (tenant_id, name, auction_on, status, version, client_action_id, created_by, updated_by)
      VALUES (${org.tenantId}::uuid, 'Leilão Sintético', ${localDateStr(new Date(), "America/Sao_Paulo")}::date, 'DRAFT', 1, gen_random_uuid(), ${org.userId}::uuid, ${org.userId}::uuid) RETURNING id`;
    await admin.$executeRaw`
      INSERT INTO auction_lots (tenant_id, event_id, process_id, status, created_by, updated_by)
      VALUES (${org.tenantId}::uuid, ${event!.id}::uuid, ${processId}::uuid, 'PLANNED', ${org.userId}::uuid, ${org.userId}::uuid)`;
    return event!.id;
  }

  let files = 0;
  function csv(processId: string, outcome: string, body: Sale, extra: Record<string, string> = {}): string {
    const line: Record<string, string> = {
      outcome, round_number: String(body.round_number), sold_amount: body.sold_amount ?? "", winner_ref: body.winner_ref ?? "", sale_note_reference: body.sale_note_reference ?? "",
      process_id: processId, auction_on: body.auction_on ?? "", lot_number: `L-${++files}`, ...extra,
    };
    return `${Object.keys(line).join(",")}\n${Object.values(line).join(",")}\n`;
  }

  async function post(org: Org, path: string, body: Record<string, unknown>) {
    return requestJson((await mounted()).baseUrl, `/api/v1${path}`, { method: "POST", headers: org.headers, body });
  }

  async function sendFile(org: Org, eventId: string, content: string): Promise<Answer> {
    const { status, body } = await post(org, `/auction-events/${eventId}/result-import`, { content, file_name: "resultado.csv" });
    const data = body.data as { status: string; replayed_count: number; applied_count: number; rejected_count: number; rows: Array<{ status: string; code?: string; changed?: string[] }> };
    assert.ok(data, `${status} ${JSON.stringify(body)}`);
    const [line] = data.rows;
    const kind = line!.status === "REJECTED" ? "recusada" : line!.status === "REPLAYED" ? "repetida" : "nova";
    assert.deepEqual([data.applied_count, data.replayed_count, data.rejected_count], [kind === "nova" ? 1 : 0, kind === "repetida" ? 1 : 0, kind === "recusada" ? 1 : 0]);
    return { kind, code: line!.code ?? undefined, changed: line!.changed, text: JSON.stringify(body), file: data.status };
  }

  async function send(door: Door, org: Org, processId: string, eventId: string, body: Sale, outcome = "SOLD", extra: Record<string, string> = {}): Promise<Answer> {
    if (door === "arquivo") return sendFile(org, eventId, csv(processId, outcome, body, extra));
    if (door === "lista") {
      const { status, body: answer } = await post(org, `/auction-events/${eventId}/results`, { results: [{ process_id: processId, outcome, ...body, ...extra }] });
      assert.equal(status, 207, JSON.stringify(answer));
      const [line] = (answer.data as { rows: Array<{ created?: boolean; code?: string; changed?: string[] }> }).rows;
      return { kind: line!.code ? "recusada" : line!.created ? "nova" : "repetida", code: line!.code, changed: line!.changed, text: JSON.stringify(answer) };
    }
    const { status, body: answer } = await post(org, `/impound-processes/${processId}/auction/sale`, { ...body, ...extra });
    const error = answer.error as { reason?: string; changed?: string[] } | undefined;
    return { kind: status === 201 ? "nova" : status === 200 ? "repetida" : "recusada", code: error ? `${status} ${error.reason}` : undefined, changed: error?.changed, text: JSON.stringify(answer) };
  }

  // Tudo o que uma recusa não pode mexer: situação, congelamento, cadeia, tentativas inteiras, editais e cobranças.
  async function snapshot(org: Org, processId: string): Promise<Record<string, unknown>> {
    const [state] = await (await mounted()).admin.$queryRaw<Array<Record<string, unknown>>>`
      SELECT p.status, p.frozen_at, p.custody_seq_head, p.custody_hash_head, p.updated_at,
        (SELECT json_agg(a ORDER BY a.round_number) FROM auction_attempts a WHERE a.tenant_id = p.tenant_id AND a.process_id = p.id) AS tentativas,
        (SELECT json_agg(d ORDER BY d.round_number) FROM auction_edicts d WHERE d.tenant_id = p.tenant_id AND d.process_id = p.id) AS editais,
        (SELECT json_agg(c ORDER BY c.id) FROM process_charges c WHERE c.tenant_id = p.tenant_id AND c.process_id = p.id) AS cobrancas,
        (SELECT json_agg(s ORDER BY s.id) FROM impound_daily_suspensions s WHERE s.tenant_id = p.tenant_id AND s.process_id = p.id) AS pausas
      FROM impound_processes p WHERE p.tenant_id = ${org.tenantId}::uuid AND p.id = ${processId}::uuid`;
    assert.ok(state, "o processo existe");
    return state;
  }

  const differs = (door: Door) => (door === "venda" ? "409 auction_result_differs" : "RESULT_DIFFERS");
  const short = ({ kind, code, changed }: Answer) => ({ kind, code, changed });

  for (const door of ["venda", "lista", "arquivo"] as const) {
    test(`resultado: diferente nunca e repeticao (${door})`, async () => {
      const { admin, client } = await mounted();
      const [posture] = await client.$queryRaw<unknown[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
      assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
      const org = await newOrg(`v1-${door}`);
      const processId = await lottedProcess(org);
      const eventId = await eventWith(org, processId);
      const firstFile = csv(processId, "SOLD", sale());
      const first = door === "arquivo" ? await sendFile(org, eventId, firstFile) : await send(door, org, processId, eventId, sale());
      assert.equal(first.kind, "nova", first.text);
      const sold = await snapshot(org, processId);
      assert.equal(sold.status, "AUCTIONED");

      const cases: Array<[string, Partial<Sale>, string[]]> = [
        ["valor", { sold_amount: "8000.00" }, ["sold_amount"]],
        ["valor por um centavo", { sold_amount: "80000.01" }, ["sold_amount"]],
        ["valor em branco", { sold_amount: undefined }, ["sold_amount"]],
        ["arrematante", { winner_ref: "Outra Pessoa Sintética" }, ["winner_ref"]],
        ["nota", { sale_note_reference: "NF-SINTETICA-2" }, ["sale_note_reference"]],
        ["os três", { sold_amount: "8000.00", winner_ref: "Outra Pessoa Sintética", sale_note_reference: "NF-SINTETICA-2" }, ["sold_amount", "winner_ref", "sale_note_reference"]],
      ];
      for (const [label, change, changed] of cases) {
        const answer = await send(door, org, processId, eventId, sale(change));
        assert.deepEqual(short(answer), { kind: "recusada", code: differs(door), changed }, `${label}: ${answer.text}`);
        if (door === "arquivo") assert.equal(answer.file, "PARTIAL", label);
        if (changed.includes("sold_amount")) assert.match(answer.text, /Valor gravado: 80000\.00; recebido: (8000\.00|80000\.01|em branco)/, label);
        for (const secret of [WINNER, NOTE, "Outra Pessoa", "NF-SINTETICA-2"]) assert.ok(!answer.text.includes(secret), `${label}: a resposta repete "${secret}"`);
        assert.deepEqual(await snapshot(org, processId), sold, `${label}: nada gravado`);
      }

      if (door !== "venda") {
        for (const outcome of ["NO_PAYMENT", "DESERTED"]) {
          const answer = await send(door, org, processId, eventId, sale(), outcome);
          assert.deepEqual(short(answer), { kind: "recusada", code: "RESULT_DIFFERS", changed: ["outcome"] }, `${outcome}: ${answer.text}`);
        }
      }

      // Igual continua repetição, também com o valor escrito sem centavos.
      for (const same of [sale(), sale({ sold_amount: "80000" })]) {
        const answer = await send(door, org, processId, eventId, same);
        assert.equal(answer.kind, "repetida", answer.text);
        if (door === "arquivo") assert.equal(answer.file, "COMPLETE");
      }
      if (door === "arquivo") assert.deepEqual(await sendFile(org, eventId, firstFile).then(({ kind, file }) => ({ kind, file })), { kind: "nova", file: "COMPLETE" }, "o mesmo arquivo devolve o recibo de sempre");
      assert.deepEqual(await snapshot(org, processId), sold, "a repetição não grava");

      // Vendido, não pago, e o mesmo vendido de novo: a venda não está mais de pé.
      await (await service()).defaultAuction(actor(org), processId, { custody_seq: (await (await service()).get(actor(org), processId)).custodySeq, round_number: 2 });
      const unpaid = await snapshot(org, processId);
      assert.equal(unpaid.status, "ACTIVE_CUSTODY");
      const again = await send(door, org, processId, eventId, sale());
      assert.deepEqual(short(again), { kind: "recusada", code: differs(door), changed: ["outcome"] }, again.text);
      if (door === "arquivo") {
        assert.equal(again.file, "PARTIAL");
        const oldFile = await sendFile(org, eventId, firstFile);
        assert.deepEqual({ ...short(oldFile), file: oldFile.file }, { kind: "recusada", code: "RESULT_DIFFERS", changed: ["outcome"], file: "PARTIAL" }, "o arquivo antigo não responde completo");
      }
      assert.deepEqual(await snapshot(org, processId), unpaid, "nada gravado depois da falta de pagamento");

      // Recibo e auditoria: só o nome do campo, nunca o arrematante nem a nota.
      const receipts = await admin.$queryRaw<Array<{ error_code: string | null; error_reason: string | null }>>`SELECT * FROM auction_result_import_rows WHERE tenant_id = ${org.tenantId}::uuid`;
      const audits = await admin.$queryRaw<Array<{ action: string; metadata: Record<string, unknown> }>>`SELECT * FROM audit_logs WHERE tenant_id = ${org.tenantId}::uuid`;
      const kept = JSON.stringify([receipts, audits]);
      for (const secret of [WINNER, NOTE, "Outra Pessoa", "NF-SINTETICA-2"]) assert.ok(!kept.includes(secret), `recibo ou auditoria guarda "${secret}"`);
      if (door === "arquivo") {
        const refused = receipts.filter((receipt) => receipt.error_code === "RESULT_DIFFERS");
        assert.equal(refused.length, cases.length + 3);
        assert.ok(refused.every((receipt) => /Mudou: /.test(receipt.error_reason ?? "")), "o recibo diz o que mudou");
      }
      if (door === "venda") {
        const notices = audits.filter((audit) => audit.action === "auction.result_differs");
        assert.deepEqual(notices.map((audit) => audit.metadata.changed).sort(), [...cases.map(([, , changed]) => changed.join(",")), "outcome"].sort());
      }
    });
  }

  test("resultado: em corrida, a venda que perdeu nao passa por repeticao nem descongela", async () => {
    const { client } = await mounted();
    const { RlsPrismaAuctionRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
    const repository = new RlsPrismaAuctionRepository(client);
    const auction = await service();
    const org = await newOrg("v1-corrida");
    for (const [label, change, expected] of [
      ["valor diferente", { sold_amount: "8000.00" }, "409 auction_result_differs"],
      ["mesma venda", {}, "repetida"],
    ] as const) {
      const processId = await lottedProcess(org);
      let winner: Record<string, unknown> | undefined;
      // A outra venda confirma depois das conferências do serviço e antes da gravação desta (que descongela e grava junto).
      let injected = 0;
      const racing = Object.create(auction, {
        repository: {
          value: new Proxy(repository, {
            get(target, property) {
              const value = Reflect.get(target, property) as unknown;
              if (typeof value !== "function") return value;
              if (property !== "recordSaleAtomic") return value.bind(target);
              return async (...args: Parameters<typeof repository.recordSaleAtomic>) => {
                injected++;
                assert.equal((await auction.recordSale(actor(org), processId, sale())).created, true);
                winner = await snapshot(org, processId);
                return target.recordSaleAtomic(...args);
              };
            },
          }),
        },
      }) as typeof auction;
      const outcome = await racing.recordSale(actor(org), processId, sale(change)).then(
        ({ created }) => (created ? "nova" : "repetida"),
        (error: { statusCode?: number; reason?: string }) => `${error.statusCode} ${error.reason}`,
      );
      assert.equal(injected, 1, `${label}: a venda concorrente foi injetada`);
      assert.equal(outcome, expected, label);
      assert.ok(winner?.frozen_at, "a venda que venceu congelou");
      assert.deepEqual(await snapshot(org, processId), winner, `${label}: a que perdeu não mexe em nada`);
    }
  });

  test("resultado: data diferente sem aceite e recusada nas tres portas", async () => {
    const org = await newOrg("v1-data");
    const processId = await lottedProcess(org);
    const eventId = await eventWith(org, processId);
    const before = await snapshot(org, processId);
    for (const door of ["venda", "lista", "arquivo"] as const) {
      for (const name of ["auction_on", "Data do leilão"]) {
        const answer = await send(door, org, processId, eventId, sale({ auction_on: undefined }), "SOLD", { [name]: localDateStr(new Date(Date.now() - MS_PER_DAY), "America/Sao_Paulo") });
        assert.deepEqual([answer.kind, answer.code], ["recusada", door === "venda" ? "422 auction_date_differs" : "AUCTION_DATE_DIFFERS"], answer.text);
      }
    }
    assert.deepEqual(await snapshot(org, processId), before, "nada gravado");
    assert.equal((await send("arquivo", org, processId, eventId, sale(), "SOLD", { auction_on: "" })).kind, "nova", "coluna de data vazia não atrapalha");
  });

  test("resultado: outra organizacao nao descobre a venda pela diferenca", async () => {
    const owner = await newOrg("v1-dona");
    const stranger = await newOrg("v1-alheia");
    const processId = await lottedProcess(owner);
    const eventId = await eventWith(owner, processId);
    assert.equal((await send("venda", owner, processId, eventId, sale())).kind, "nova");
    const before = await snapshot(owner, processId);
    const path = (id: string) => `/impound-processes/${id}/auction/sale`;
    const foreign = await post(stranger, path(processId), sale({ sold_amount: "8000.00" }));
    const missing = await post(stranger, path(randomUUID()), sale({ sold_amount: "8000.00" }));
    assert.deepEqual([foreign.status, foreign.body], [missing.status, missing.body]);
    assert.equal(foreign.status, 404);
    const list = await post(stranger, `/auction-events/${eventId}/results`, { results: [{ process_id: processId, outcome: "SOLD", ...sale({ sold_amount: "8000.00" }) }] });
    const file = await post(stranger, `/auction-events/${eventId}/result-import`, { content: csv(processId, "SOLD", sale({ sold_amount: "8000.00" })) });
    assert.deepEqual([list.status, list.body.error?.reason, file.status, file.body.error?.reason], [404, "event_not_found", 404, "event_not_found"]);
    assert.deepEqual(await snapshot(owner, processId), before);
  });

  test("resultado: o repositorio em memoria decide igual", async () => {
    const { InMemoryAuctionRepository } = await import("../src/modules/auction/auction.repository.js");
    const ids = { tenantId: randomUUID(), processId: randomUUID() };
    let cleared = 0;
    const repository = new InMemoryAuctionRepository({ findProcessById: async () => ({ ...ids, id: ids.processId, status: "AUCTIONED" }), clearLegacyFreeze: async () => { cleared++; return true; } } as never);
    const attempts = (repository as unknown as { attempts: Array<Record<string, unknown>> }).attempts;
    const base = { ...ids, createdAt: new Date(), updatedAt: new Date() };
    attempts.push({ ...base, id: randomUUID(), roundNumber: 1, outcome: "SOLD", soldAmount: "80000.00", winnerRef: WINNER, saleNoteReference: NOTE });
    const run = (soldAmount: string) => repository.recordSaleAtomic({ ...ids, expectedFrom: "LOTTED", roundNumber: 1, soldAmount, winnerRef: WINNER, saleNoteReference: NOTE, occurredAt: new Date() } as never)
      .then(({ created }) => ({ created }), ({ reason, changed }: { reason: string; changed: string[] }) => ({ reason, changed }));
    assert.deepEqual(await run("80000.00"), { created: false });
    assert.deepEqual(await run("8000.00"), { reason: "auction_result_differs", changed: ["sold_amount"] });
    assert.deepEqual([await repository.thawLegacyFreezeAtomic(ids.tenantId, ids.processId, "LOTTED"), cleared], [false, 0]);
    attempts.push({ ...base, id: randomUUID(), roundNumber: 2, outcome: "NO_PAYMENT", defaultedSaleRound: 1 });
    assert.deepEqual(await run("80000.00"), { reason: "auction_result_differs", changed: ["outcome"] });
  });
}

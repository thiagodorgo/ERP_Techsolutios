import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { chamar, montarOsPatio, novaOs, novaPessoa, type MundoOsPatio, type Pessoa } from "./helpers/os-patio-mundo.js";
import { desmontarSessaoReal } from "./helpers/users-seg-desativado-sessao.js";

// Painel de vistorias no banco: sessão real, papel sem bypass de RLS, duas organizações e dois pátios. As regras puras
// estão em tests/checklist-overview.test.ts; aqui se prova que o SQL diz o mesmo e não atravessa pátio nem organização.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("o painel de vistorias exige DATABASE_URL e um PostgreSQL migrado", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  type World = MundoOsPatio & {
    company: Pessoa;
    inYard1: Pessoa;
    inYard2: Pessoa;
    technician: Pessoa;
    os: { yard1: string; yard2: string; technician: string };
    runs: Record<"yard1" | "yard2" | "technician" | "divergentYesterday" | "tooOld" | "replaced" | "reopened" | "cancelled" | "custody1" | "custody2" | "standalone" | "borrowed" | "otherOrg", string>;
    photoId: string;
  };
  let worldPromise: Promise<World> | undefined;
  const world = () => (worldPromise ??= build());
  // Guardado antes da semente: se ela falhar no meio, o servidor ainda fecha e o arquivo termina.
  let opened: MundoOsPatio | undefined;
  after(async () => {
    await worldPromise?.catch(() => undefined);
    if (opened) await desmontarSessaoReal(opened.h);
  });

  async function template(m: MundoOsPatio, tenant_id: string) {
    const { id } = await m.h.admin.checklistTemplate.create({
      data: { tenant_id, name: `Painel ${randomUUID().slice(0, 8)}`, type: "custom", status: "published", schema: {}, published_at: new Date() },
    });
    const component = async (type: string, order_index: number) =>
      (await m.h.admin.checklistTemplateComponent.create({
        data: { tenant_id, template_id: id, component_key: type, type, label: `Campo ${type}`, order_index, config: {}, validation_rules: {}, visibility_rules: {} },
      })).id;
    return {
      id, observation: await component("observation", 0), photo: await component("photo_upload", 1), damage: await component("damage_map", 2),
      acknowledgement: await component("acknowledgement", 3), comparison: await component("comparison", 4),
    };
  }

  async function build(): Promise<World> {
    const m = (opened = await montarOsPatio(connectionString!, "vistorias-painel"));
    const { admin } = m.h;
    const company = await novaPessoa(m, ["tenant_admin"], "empresa");
    const inYard1 = await novaPessoa(m, ["tenant_admin"], { patios: [m.p1] });
    const inYard2 = await novaPessoa(m, ["tenant_admin"], { patios: [m.p2] });
    const technician = await novaPessoa(m, ["field_technician"], "nenhum");
    const service_details = { plate: "PNL1A23", vehicle: "Fiat Uno", color: "Branco" };
    const assigned = { status: "assigned", assigned_user_id: technician.userId, assigned_operator_id: technician.userId };
    const os = {
      yard1: await novaOs(m, "Do pátio um", { yard_id: m.p1, authority_unit_id: m.unidade1, status: "open", service_details }),
      // Sem pátio gravado: vale o padrão da unidade do órgão.
      yard2: await novaOs(m, "Do pátio dois", { authority_unit_id: m.unidade2, status: "open", service_details }),
      technician: await novaOs(m, "Do técnico, no pátio dois", { authority_unit_id: m.unidade2, service_details, ...assigned }),
    };
    const foreignOs = await novaOs(m, "De fora", { authority_unit_id: m.unidadeFora, status: "open", service_details }, m.outraOrg);
    const profile = await admin.jurisdictionProfile.create({ data: { tenant_id: m.org, name: "Perfil do painel", scope: "PUBLIC_AGREEMENT" } });
    const custody = async (yard_id: string, vehicle_plate: string) =>
      (await admin.impoundProcess.create({
        data: {
          tenant_id: m.org, profile_id: profile.id, yard_id, origin_authority: "Autoridade", vehicle_plate, vehicle_model: "Gol", status: "ACTIVE_CUSTODY", entered_at: new Date(),
          regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60,
          regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
        },
      })).id;

    const own = await template(m, m.org);
    const foreign = await template(m, m.outraOrg);
    const run = async (kind: string | null, id: string | null, data: Record<string, unknown> = {}, tenant_id = m.org) =>
      (await admin.checklistRun.create({
        data: { tenant_id, template_id: tenant_id === m.org ? own.id : foreign.id, template_version: 1, related_entity_type: kind, related_entity_id: id, ...data } as never,
      })).id;
    const { businessDayStart, overviewWindow } = await import("../src/modules/checklists/checklist-overview.types.js");
    const { days } = overviewWindow(new Date());
    const [first, today] = [businessDayStart(days[0]!).getTime(), businessDayStart(days.at(-1)!).getTime()];
    const onOs = (id: string, data: Record<string, unknown> = {}) => run("work_order", id, data);
    const replaced = await onOs(os.yard1, { status: "completed", completed_at: new Date(today) });
    const runs = {
      yard1: await onOs(os.yard1, { status: "completed", completed_at: new Date(today), started_by: inYard1.userId, completed_by: inYard1.userId }),
      yard2: await onOs(os.yard2, { status: "pending_acknowledgement" }),
      technician: await onOs(os.technician, { started_at: new Date(first - 86_400_000 * 40) }),
      divergentYesterday: await onOs(os.yard1, { status: "completed_with_divergence", completed_at: new Date(today - 1000) }),
      tooOld: await onOs(os.yard1, { status: "completed", completed_at: new Date(first - 1000) }),
      replaced,
      reopened: await onOs(os.yard1, { reopened_from_run_id: replaced, reopen_reason: "Correção" }),
      cancelled: await onOs(os.yard1, { status: "cancelled" }),
      custody1: await run("impound_process", await custody(m.p1, "CST1A11")),
      custody2: await run("impound_process", await custody(m.p2, "CST2B22")),
      standalone: await run(null, null, { started_by: inYard2.userId }),
      // Texto livre no banco: uma vistoria daqui que cita a OS da outra organização.
      borrowed: await onOs(foreignOs),
      otherOrg: await run("work_order", foreignOs, {}, m.outraOrg),
    };
    const base = { tenant_id: m.org, run_id: runs.yard1, metadata: {} };
    await admin.checklistRunAnswer.create({ data: { ...base, component_id: own.observation, value: "" } });
    await admin.checklistRunAnswer.create({ data: { ...base, component_id: own.comparison, value: "não conta" } });
    const photo = await admin.checklistAttachment.create({
      data: { ...base, component_id: own.photo, file_url: "s3://balde-secreto/caminho.jpg", mime_type: "image/jpeg", metadata: { storageKey: "chave/secreta.jpg", storageProvider: "s3", stage: "after" } },
    });
    for (const x of [1, 2]) await admin.checklistMarker.create({ data: { ...base, component_id: own.damage, x, y: 1, marker_type: "damage" } });
    await admin.checklistRunAnswer.create({ data: { ...base, run_id: runs.yard2, component_id: own.observation, value: false } });
    return { ...m, company, inYard1, inYard2, technician, os, runs, photoId: photo.id };
  }

  const overview = async (m: World, who: Pessoa, query = "") => {
    const response = await chamar(m, who, `/checklist-runs/overview?limit=100${query}`);
    assert.equal(response.status, 200, JSON.stringify(response.body).slice(0, 300));
    return response.body.data;
  };
  const ids = (data: { items: { runId: string }[] }) => data.items.map((item) => item.runId).sort();
  const people = (m: World) => ({ company: m.company, inYard1: m.inYard1, inYard2: m.inYard2, technician: m.technician });

  test("PVD-01 cada pessoa vê só as vistorias do alcance dela, e a de outra organização nunca", async () => {
    const m = await world();
    const { yard1, yard2, technician, divergentYesterday, reopened, custody1, custody2, standalone, borrowed, ...hidden } = m.runs;
    const expected = {
      company: [yard1, yard2, technician, divergentYesterday, reopened, custody1, custody2, standalone, borrowed],
      inYard1: [yard1, divergentYesterday, reopened, custody1],
      inYard2: [yard2, technician, custody2, standalone],
      technician: [technician],
    };
    for (const [name, who] of Object.entries(people(m))) {
      const seen = expected[name as keyof typeof expected];
      assert.deepEqual(ids(await overview(m, who)), [...seen].sort(), name);
      const missing = await chamar(m, who, `/checklist-runs/${randomUUID()}/overview`);
      assert.equal(missing.status, 404);
      for (const [key, runId] of Object.entries(m.runs)) {
        const detail = await chamar(m, who, `/checklist-runs/${runId}/overview`);
        if (seen.includes(runId)) assert.equal(detail.status, 200, `${name} ${key}`);
        // A antiga e a substituída continuam existindo para quem as alcança; a cancelada e a de fora, para ninguém.
        else if (["tooOld", "replaced"].includes(key) && ["company", "inYard1"].includes(name)) assert.equal(detail.status, 200, `${name} ${key}`);
        else assert.deepEqual(detail, missing, `${name} ${key}`);
        const sheet = await chamar(m, who, `/checklist-runs/${runId}/print`);
        const custody = key.startsWith("custody") && detail.status === 200;
        assert.equal(sheet.status, custody ? 409 : detail.status, `impressão ${name} ${key}`);
      }
    }
    assert.ok(hidden.otherOrg);
    const lent = (await overview(m, m.company)).items.find((item: { runId: string }) => item.runId === borrowed);
    assert.deepEqual([lent.workOrderId, lent.workOrderCode, lent.yardName, lent.technicianName], [null, null, null, null]);
    assert.equal((await chamar(m, m.company, `/checklist-runs/${borrowed}/overview`)).body.data.vehicle.plate, null);
  });

  test("PVD-02 as OS do painel são as mesmas que a lista de OS mostra à pessoa", async () => {
    const m = await world();
    const withRuns = Object.values(m.os);
    for (const [name, who] of Object.entries(people(m))) {
      const response = await chamar(m, who, "/work-orders?limit=100");
      assert.equal(response.status, 200, name);
      const listed = response.body.items.map((item: { id: string }) => item.id).filter((id: string) => withRuns.includes(id)).sort();
      const inPanel = (await overview(m, who)).items.map((item: { workOrderId: string | null }) => item.workOrderId).filter(Boolean);
      assert.deepEqual([...new Set(inPanel)].sort(), listed, name);
      assert.ok(listed.length > 0, name);
    }
  });

  test("PVD-03 cada número é o tamanho da lista que ele abre", async () => {
    const m = await world();
    const { counters, byType, completedLast7Days } = await overview(m, m.company);
    assert.deepEqual(counters, { inProgress: 6, pending: 1, completedToday: 1, withDivergence: 1 });
    assert.deepEqual(byType, [{ type: "custom", label: "Personalizado", total: 9 }]);
    assert.deepEqual(completedLast7Days.map((day: { total: number }) => day.total), [0, 0, 0, 0, 0, 1, 1]);
    for (const [name, who] of Object.entries(people(m))) {
      for (const filter of ["", `&yardId=${m.p1}`, `&technicianId=${m.technician.userId}`, "&search=osp-", "&search=pnl-1a", "&search=%25"]) {
        const page = await overview(m, who, filter);
        const size = async (extra: string) => (await overview(m, who, `${filter}${extra}`)).items.length;
        const label = `${name} ${filter}`;
        assert.equal(page.counters.inProgress, await size("&status=in_progress"), label);
        assert.equal(page.counters.pending, await size("&status=pending"), label);
        assert.equal(page.counters.withDivergence, await size("&status=divergent"), label);
        assert.equal(page.counters.completedToday, await size("&status=completed&range=today"), label);
        for (const day of page.completedLast7Days.slice(-2)) assert.equal(day.total, await size(`&date=${day.date}`), `${label} ${day.date}`);
        assert.equal(page.byType.reduce((sum: number, entry: { total: number }) => sum + entry.total, 0), page.items.length, label);
      }
    }
  });

  test("PVD-04 respondidos da lista e do detalhe são o mesmo número, sem endereço de armazenamento", async () => {
    const m = await world();
    const page = await overview(m, m.company);
    for (const item of page.items) {
      const { body } = await chamar(m, m.company, `/checklist-runs/${item.runId}/overview`);
      assert.deepEqual([item.answered, item.total], [body.data.answered, body.data.total], item.runId);
    }
    const item = page.items.find((entry: { runId: string }) => entry.runId === m.runs.yard1);
    assert.deepEqual([item.answered, item.total], [2, 4], "foto e avaria; resposta vazia e comparação não contam");
    const pending = page.items.find((entry: { runId: string }) => entry.runId === m.runs.yard2);
    assert.deepEqual([pending.answered, pending.yardName], [1, "Pátio dois"], "falso é resposta; o pátio vem da unidade");
    const detail = (await chamar(m, m.company, `/checklist-runs/${m.runs.yard1}/overview`)).body.data;
    assert.equal(detail.damages, 2);
    assert.deepEqual(detail.photos.map(({ takenAt: _takenAt, ...photo }: Record<string, unknown>) => photo), [
      { id: m.photoId, label: "Campo photo_upload", stage: "after", status: "available" },
    ]);
    const sheet = (await chamar(m, m.company, `/checklist-runs/${m.runs.yard1}/print`)).body.data;
    assert.equal(sheet.letterhead.yardId, m.p1);
    assert.deepEqual([sheet.vehicle, sheet.damages.length, sheet.photos.length], [detail.vehicle, 2, 1]);
    assert.ok(sheet.workOrderCode && sheet.yardName && sheet.completedAt);
    for (const body of [page, detail, sheet]) assert.doesNotMatch(JSON.stringify(body), /balde-secreto|secreta|storage|file_?url|bucket|tenant/i);
  });

  test("PVD-06 a vistoria de pátio traz o processo dela; a de OS não traz nenhum", async () => {
    const m = await world();
    const processOf = async (who: Pessoa, runId: string) => (await chamar(m, who, `/checklist-runs/${runId}/overview`)).body.data.processId;
    const { related_entity_id } = await m.h.admin.checklistRun.findUniqueOrThrow({ where: { id: m.runs.custody1 } });
    assert.equal(await processOf(m.inYard1, m.runs.custody1), related_entity_id);
    assert.equal(await processOf(m.company, m.runs.yard1), null);
    assert.equal(await processOf(m.technician, m.runs.technician), null);
  });

  test("PVD-05 placa só para quem já a vê: na linha aberta e na busca", async () => {
    const m = await world();
    const { runs } = m;
    const plate = async (who: Pessoa, runId: string) => (await chamar(m, who, `/checklist-runs/${runId}/overview`)).body.data.vehicle.plate;
    assert.equal(await plate(m.company, runs.yard1), "PNL1A23");
    assert.equal(await plate(m.inYard1, runs.custody1), "CST1A11");
    assert.equal(await plate(m.technician, runs.technician), null);
    assert.deepEqual(ids(await overview(m, m.company, "&search=cst-2b")), [runs.custody2]);
    assert.deepEqual(ids(await overview(m, m.inYard1, "&search=cst2b22")), [], "a placa do outro pátio não se acha");
    assert.deepEqual(ids(await overview(m, m.technician, "&search=pnl1a23")), []);
  });

  test("PVD-06 as páginas percorrem a lista inteira na mesma ordem", async () => {
    const m = await world();
    const whole = (await overview(m, m.company)).items.map((item: { runId: string }) => item.runId);
    const walked: string[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const { body } = await chamar(m, m.company, `/checklist-runs/overview?limit=2&cursor=${cursor}`);
      walked.push(...body.data.items.map((item: { runId: string }) => item.runId));
      cursor = body.data.nextCursor;
      assert.ok(walked.length <= whole.length, "a paginação não anda em círculo");
    }
    assert.deepEqual(walked, whole);
  });
}

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { PrismaClient } from "@prisma/client";

import { toExpenseReportDto } from "../src/modules/expense-management/expense-management.dto.js";
import { ExpenseReceiptService } from "../src/modules/expense-management/expense-receipt.service.js";
import type { ExpenseReport, FuelExpenseRow, ListResult } from "../src/modules/expense-management/expense-management.types.js";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { assertApplicationNamePropagated, buildApplicationName, withApplicationName } from "./helpers/pg-barrier.js";

// -----------------------------------------------------------------------------------------------
// B-FROTA-RDV — o RDV do app com destino por módulo de Frota, sob PostgreSQL REAL.
//
// O serviço roda num papel efêmero SEM superusuário e SEM BYPASSRLS (o único arranjo em que o RLS existe). Três
// organizações: A (módulo `vehicles` ligado), B (desligado) e C (outra organização, ligado). Prova:
//   T-02 combustível com `vehicles` → item + exatamente um FuelLog ligado ao item;
//   T-03 `vehicles` desligado → combustível e dano ficam só no RDV;
//   T-04 dano → um Damage da viatura + anexo derivado do comprovante GUARDADO, sem tocar vistoria;
//   T-05 viatura de outra organização e OS de pátio/filial fora do alcance → 404 uniforme e zero escrita;
//        `tenant_id` forjado no payload é ignorado;
//   T-06 retry do mesmo ator devolve a mesma referência; outro ator conflita; erro depois da escrita reverte tudo.
// Disciplina: organização descartável por teste, asserções escopadas ao tenant, teardown escopado em ordem de FK.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const applicationName = buildApplicationName("b-frota-rdv");

const TECH = ["expense_report:read_own", "expense_report:create", "expense_report:update", "expense_report:submit", "expense_sync:write"];

type Actor = { tenantId: string; userId: string; roles: never[]; permissions: string[] };
type SyncResult = { clientActionId: string; type: string; status: string; resultRef?: string; replayed: boolean; errorCode: string | null };

if (!connectionString) {
  test("B-FROTA-RDV -db exige DATABASE_URL e um banco migrado", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  process.env.LOG_LEVEL = "silent";
  const connection = withApplicationName(connectionString, applicationName);
  let h: Awaited<ReturnType<typeof bootstrap>>;

  before(async () => {
    h = await bootstrap(connection);
  });

  after(async () => {
    await h?.close();
  });

  test("[CA-02] fuel com vehicles grava item e um FuelLog", async () => {
    const rows = (await h.roleClient.$queryRaw`
      SELECT r.rolsuper AS "super", r.rolbypassrls AS "bypass" FROM pg_roles r WHERE r.rolname = current_user
    `) as Array<{ super: boolean; bypass: boolean }>;
    assert.deepEqual(rows[0], { super: false, bypass: false }, "o serviço roda sem superusuário e sem BYPASSRLS");

    const t = await h.seedTenant("t02", ["vehicles"]);
    const reportId = await h.createReport(t, t.tech);
    const [result] = await h.sync(t.tech, [
      h.itemAction(randomUUID(), reportId, { categoryKey: "fuel", amount: 150, vehicleId: t.vehicleId, fuelLiters: "20.5", odometerKm: "12345" }),
    ]);
    assert.equal(result?.status, "processed", JSON.stringify(result));

    const item = await h.admin.expenseItem.findFirstOrThrow({ where: { tenant_id: t.tenantId, id: result!.resultRef! } });
    const logs = await h.admin.fuelLog.findMany({ where: { tenant_id: t.tenantId } });
    assert.equal(logs.length, 1, "exatamente um FuelLog");
    assert.equal(item.fleet_effect_kind, "fuel_log");
    assert.equal(item.fleet_effect_id, logs[0].id, "o item aponta para o FuelLog criado");
    assert.equal(logs[0].vehicle_id, t.vehicleId);
    assert.equal(logs[0].operator_id, t.tech.userId);
    assert.equal(logs[0].liters.toString(), "20.5");
    assert.equal(logs[0].total_value?.toString(), "150");
    assert.equal(logs[0].odometer, 12345);
    assert.equal(logs[0].payment_mode, "expense_report");
    assert.equal(await h.admin.financialTitle.count({ where: { tenant_id: t.tenantId, source_type: "fuel_log", source_id: logs[0].id, deleted_at: null } }), 0);
    assert.equal(item.fuel_liters?.toString(), "20.5", "litros como decimal, nunca float");
    assert.equal(await h.admin.damage.count({ where: { tenant_id: t.tenantId } }), 0);

    const financeReader = { ...t.tech2, permissions: ["expense_report:read"] };
    const report: ExpenseReport = await h.service.getReport(financeReader, reportId);
    const expenses = toExpenseReportDto(report);
    assert.equal(expenses.totalAmount, 150);
    assert.equal(expenses.items.length, 1);
    assert.equal(expenses.items[0].id, item.id);
    assert.equal(expenses.items[0].categoryKey, "fuel");
    assert.equal(expenses.items[0].amount, 150);
  });

  test("[J1-2] RDV REST e sync recusam autor inativo sem gravar item ou efeito", async () => {
    const t = await h.seedTenant("fuel-operator", ["vehicles"]);
    const reportId = await h.createReport(t, t.tech);
    const payload = {
      spentAt: "2026-12-18T10:00:00.000Z", categoryKey: "fuel", amount: 100,
      vehicleId: t.vehicleId, fuelLiters: "10", odometerKm: "1000",
    };
    const action = h.itemAction(randomUUID(), reportId, payload);
    await h.admin.user.update({ where: { id: t.tech.userId }, data: { status: "inactive" } });
    const before = await h.footprint(t.tenantId);
    const invalidOperator = (error: unknown) => isDomainError(error, 422, "fuel_operator_invalid");

    await assert.rejects(h.service.addItem(t.tech, reportId, payload), invalidOperator);
    assert.deepEqual(await h.footprint(t.tenantId), before);
    await assert.rejects(h.sync(t.tech, [action]), invalidOperator);
    assert.deepEqual(await h.footprint(t.tenantId), before);

    // A rota usa o autor autenticado. Identidades que não pertencem à sessão
    // só são exercitadas aqui como referências inválidas na entrada do repositório.
    const other = await h.seedTenant("fuel-operator-other", ["vehicles"]);
    for (const actorUserId of [randomUUID(), other.tech.userId]) {
      await assert.rejects(h.repository.addItem({
        ...payload, spentAt: new Date(payload.spentAt), currency: "BRL",
        tenantId: t.tenantId, reportId, actorUserId,
      }), invalidOperator);
      assert.deepEqual(await h.footprint(t.tenantId), before);
    }

    await h.admin.user.update({ where: { id: t.tech.userId }, data: { status: "active" } });
    const item = await h.service.addItem(t.tech, reportId, payload);
    const log = await h.admin.fuelLog.findFirstOrThrow({ where: { tenant_id: t.tenantId, id: item.fleetEffectId } });
    assert.equal(log.operator_id, t.tech.userId);
  });

  test("[CA-03] vehicles desligado mantém fuel e damage somente no RDV", async () => {
    const t = await h.seedTenant("t03", []);
    const reportId = await h.createReport(t, t.tech);
    const results = await h.sync(t.tech, [
      h.itemAction(randomUUID(), reportId, { categoryKey: "fuel", amount: 90, vehicleId: t.vehicleId, fuelLiters: "10", odometerKm: "500" }),
      h.itemAction(randomUUID(), reportId, { categoryKey: "damage", amount: 300, vehicleId: t.vehicleId, damageDescription: "Retrovisor quebrado" }),
    ]);
    assert.deepEqual(results.map((r) => r.status), ["processed", "processed"], JSON.stringify(results));

    const items = await h.admin.expenseItem.findMany({ where: { tenant_id: t.tenantId } });
    assert.equal(items.length, 2, "as duas despesas ficam no RDV");
    assert.deepEqual(items.map((i: { fleet_effect_kind: string | null }) => i.fleet_effect_kind), [null, null]);
    assert.equal(await h.admin.fuelLog.count({ where: { tenant_id: t.tenantId } }), 0, "nenhum FuelLog com o módulo desligado");
    assert.equal(await h.admin.damage.count({ where: { tenant_id: t.tenantId } }), 0, "nenhum Damage com o módulo desligado");

    const financeReader = { ...t.tech2, permissions: ["expense_report:read"] };
    const report: ExpenseReport = await h.service.getReport(financeReader, reportId);
    const fuel = toExpenseReportDto(report).items.filter(({ categoryKey }) => categoryKey === "fuel");
    assert.equal(fuel.length, 1);
    assert.equal(fuel[0].amount, 90);
    assert.equal(fuel[0].fleetEffect, null);
    assert.equal("elapsedHours" in fuel[0], false);
  });

  test("Financeiro recorta abastecimentos pelo pátio gravado na OS, com ou sem Frota", async () => {
    for (const modules of [["vehicles"], []]) {
      const t = await h.seedTenant("fuel-finance-yard", modules);
      const scope = await h.admin.userAccessScope.findFirstOrThrow({
        where: { tenant_id: t.tenantId, user_id: t.tech.userId }, select: { branch_id: true },
      });
      const yard = await h.admin.yard.create({
        data: { tenant_id: t.tenantId, branch_id: scope.branch_id, name: "Pátio do RDV", address: "Endereço sintético" },
      });
      await h.admin.workOrder.update({ where: { id: t.workOrderAllowed }, data: { yard_id: yard.id } });
      await h.admin.userAccessScope.updateMany({
        where: { tenant_id: t.tenantId, user_id: t.tech2.userId },
        data: { scope_type: "YARD", branch_id: null, yard_id: yard.id },
      });
      const fuel = { categoryKey: "fuel", amount: 125, vehicleId: t.vehicleId, fuelLiters: "20", odometerKm: "2000" };
      const linkedReport = await h.createReport(t, t.tech, t.workOrderAllowed);
      const linked = await h.sync(t.tech, [h.itemAction(randomUUID(), linkedReport, fuel)]);
      assert.equal(linked[0]?.status, "processed");
      const standalone = await h.createReport(t, t.tech);
      const other = await h.sync(t.tech, [h.itemAction(randomUUID(), standalone, { ...fuel, odometerKm: "2100" })]);
      assert.equal(other[0]?.status, "processed");

      const maintenance = { categoryKey: "maintenance", amount: 234, maintenanceDescription: "Troca de pneu", odometerKm: "2000" };
      const [linkedMaintenance, standaloneMaintenance] = await h.sync(t.tech, [
        h.itemAction(randomUUID(), linkedReport, maintenance),
        h.itemAction(randomUUID(), standalone, maintenance),
      ]);
      assert.equal(linkedMaintenance?.status, "processed");
      assert.equal(standaloneMaintenance?.status, "processed");

      const finance = { ...t.tech2, permissions: ["expense_report:read"] };
      const field: ListResult<FuelExpenseRow> = await h.service.listFuelExpenses(finance, { view: "field" });
      assert.deepEqual(new Set(field.items.map(({ id }) => id)), new Set([linked[0]?.resultRef, linkedMaintenance?.resultRef]));
      assert.equal(field.total, 2);
      const author = await h.admin.user.findUniqueOrThrow({ where: { id: t.tech.userId }, select: { name: true } });
      assert.deepEqual(field.items.map(({ employeeName }) => employeeName), [author.name, author.name]);
      assert.equal((await h.service.listFuelExpenses(finance, { view: "field", category: "maintenance" })).items[0]?.amount, 234);
      const receiptService = new ExpenseReceiptService(h.repository);
      const linkedItemId = linkedMaintenance!.resultRef!;
      const standaloneItemId = standaloneMaintenance!.resultRef!;
      for (const itemId of [linkedItemId, standaloneItemId]) {
        await h.repository.createExpenseReceipt({
          tenantId: t.tenantId, itemId, actorUserId: t.tech.userId, mimeType: "image/jpeg",
          localHash: "a".repeat(64), uploadStatus: "uploaded", fileKey: `local:exemplo/${itemId}.jpg`,
        });
      }
      const document = await receiptService.getReceipt(finance, { reportId: linkedReport, itemId: linkedItemId });
      assert.match(document.downloadUrl, /\/receipt\/file$/);
      await assert.rejects(() => receiptService.getReceipt(finance, { reportId: standalone, itemId: standaloneItemId }),
        (error: unknown) => (error as { statusCode?: number }).statusCode === 404);
      const expected = [{ id: linked[0]?.resultRef, reportId: linkedReport, yardId: yard.id, amount: 125 }];
      for (const query of [{}, { yard_id: yard.id }]) {
        const result: ListResult<FuelExpenseRow> = await h.service.listFuelExpenses(finance, query);
        assert.equal(result.total, 1);
        assert.deepEqual(result.items.map(({ id, reportId, yardId, amount }) => ({ id, reportId, yardId, amount })), expected);
      }
    }
  });

  test("[CA-04] damage cria Damage e anexo sem tocar avaria de vistoria", async () => {
    const t = await h.seedTenant("t04", ["vehicles"]);
    const reportId = await h.createReport(t, t.tech);
    const checklistBefore = await h.checklistFootprint(t.tenantId);
    const [result] = await h.sync(t.tech, [
      h.itemAction(randomUUID(), reportId, { categoryKey: "damage", amount: 420, vehicleId: t.vehicleId, damageDescription: "Para-choque amassado" }),
    ]);
    assert.equal(result?.status, "processed", JSON.stringify(result));
    const item = await h.admin.expenseItem.findFirstOrThrow({ where: { tenant_id: t.tenantId, id: result!.resultRef! } });
    const damages = await h.admin.damage.findMany({ where: { tenant_id: t.tenantId } });
    assert.equal(damages.length, 1, "exatamente um Damage");
    assert.equal(item.fleet_effect_kind, "damage");
    assert.equal(item.fleet_effect_id, damages[0].id);
    assert.equal(damages[0].vehicle_id, t.vehicleId);
    assert.equal(damages[0].descricao, "Para-choque amassado");
    assert.equal(damages[0].origem, "expense_report");
    assert.equal(damages[0].custo_real?.toString(), "420");
    // B-FROTA-DANO-APROVACAO × B-FROTA-RDV — o dano do RDV não declara motorista: nasce `no_driver`, sem proposta
    // (discount_status é NOT NULL sem DEFAULT; sem o valor no caminho do RDV o insert falha).
    assert.equal(damages[0].discount_status, "no_driver");
    assert.equal(damages[0].responsible_operator_profile_id, null);
    assert.equal(damages[0].discount_proposed_amount, null);
    assert.equal(await h.admin.fuelLog.count({ where: { tenant_id: t.tenantId } }), 0);

    // Comprovante ainda NÃO guardado: nenhum anexo. Guardado (`uploaded`): um anexo-referência, sem chave de storage.
    await h.repository.createExpenseReceipt({ tenantId: t.tenantId, actorUserId: t.userId, itemId: item.id, localHash: "b".repeat(64), mimeType: "image/jpeg", uploadStatus: "failed" });
    assert.equal(await h.admin.damageAttachment.count({ where: { tenant_id: t.tenantId } }), 0, "sem anexo antes de uploaded");
    const receipt = await h.repository.createExpenseReceipt({ tenantId: t.tenantId, actorUserId: t.userId, itemId: item.id, localHash: "a".repeat(64), mimeType: "image/jpeg", uploadStatus: "uploaded", fileKey: "local:tenant/x/receipt.jpg" });
    const attachments = await h.admin.damageAttachment.findMany({ where: { tenant_id: t.tenantId } });
    assert.equal(attachments.length, 1, "um anexo derivado do comprovante guardado");
    assert.equal(attachments[0].damage_id, damages[0].id);
    assert.equal(attachments[0].storage_key, null, "o anexo não carrega a chave de storage do comprovante");
    assert.equal(attachments[0].storage_provider, null);
    assert.equal((attachments[0].metadata as { receiptId?: string }).receiptId, receipt.id);

    assert.deepEqual(await h.checklistFootprint(t.tenantId), checklistBefore, "vistoria/mapa de avarias intocados");
  });

  test("[CA-05] claim e alcance impedem viatura e OS cruzadas", async () => {
    const t = await h.seedTenant("t05", ["vehicles"]);
    const other = await h.seedTenant("t05-c", ["vehicles"]);
    const reportId = await h.createReport(t, t.tech);

    for (const [label, service] of [["rls", h.service], ["superusuário", h.adminService]] as const) {
      const before = await h.footprint(t.tenantId);
      const otherBefore = await h.footprint(other.tenantId);
      await assert.rejects(
        h.sync(t.tech, [
          h.itemAction(randomUUID(), reportId, {
            categoryKey: "fuel", amount: 50, vehicleId: other.vehicleId, fuelLiters: "5", odometerKm: "10",
            tenant_id: other.tenantId, tenantId: other.tenantId,
          }),
        ], service),
        (error: unknown) => isDomainError(error, 404, "not_found"),
        `${label}: viatura de outra organização → 404 uniforme`,
      );
      assert.deepEqual(await h.footprint(t.tenantId), before, `${label}: zero escrita na organização do ator`);
      assert.deepEqual(await h.footprint(other.tenantId), otherBefore, `${label}: zero escrita na outra organização`);
    }

    // `tenant_id` forjado no payload é ignorado: a escrita vai para a organização da claim.
    const [ok] = await h.sync(t.tech, [
      h.itemAction(randomUUID(), reportId, { categoryKey: "fuel", amount: 50, vehicleId: t.vehicleId, fuelLiters: "5", odometerKm: "10", tenant_id: other.tenantId, tenantId: other.tenantId }),
    ]);
    assert.equal(ok?.status, "processed");
    assert.equal(await h.admin.fuelLog.count({ where: { tenant_id: t.tenantId } }), 1);
    assert.equal(await h.admin.fuelLog.count({ where: { tenant_id: other.tenantId } }), 0);

    // OS de filial fora do alcance do técnico → 404 e zero efeito; filial dentro do alcance → efeito.
    const deniedReport = await h.createReport(t, t.tech, t.workOrderDenied);
    const beforeDenied = await h.footprint(t.tenantId);
    await assert.rejects(
      h.sync(t.tech, [h.itemAction(randomUUID(), deniedReport, { categoryKey: "damage", amount: 80, vehicleId: t.vehicleId, damageDescription: "Risco" })]),
      (error: unknown) => isDomainError(error, 404, "not_found"),
      "OS fora do alcance → 404",
    );
    assert.deepEqual(await h.footprint(t.tenantId), beforeDenied, "OS fora do alcance: nenhum item, efeito ou recibo");

    const allowedReport = await h.createReport(t, t.tech, t.workOrderAllowed);
    const [allowed] = await h.sync(t.tech, [h.itemAction(randomUUID(), allowedReport, { categoryKey: "damage", amount: 80, vehicleId: t.vehicleId, damageDescription: "Risco" })]);
    assert.equal(allowed?.status, "processed", "OS dentro do alcance gera o efeito");
    assert.equal(await h.admin.damage.count({ where: { tenant_id: t.tenantId, work_order_id: t.workOrderAllowed } }), 1);
  });

  test("abastecimento do RDV em viatura de outro pátio é recusado só naquela ação, salvo na OS em que ela rodou", async () => {
    const t = await h.seedTenant("rdv-patio", ["vehicles"]);
    const filiais = await h.admin.branch.findMany({ where: { tenant_id: t.tenantId } });
    const patio = (codigo: string) => h.admin.yard.create({
      data: { tenant_id: t.tenantId, branch_id: filiais.find((filial: { code: string }) => filial.code.startsWith(codigo))!.id, name: `Pátio ${codigo}`, address: "Endereço sintético" },
    });
    const [meu, alheio] = [await patio("A"), await patio("D")];
    await h.admin.userAccessScope.create({
      data: { tenant_id: t.tenantId, user_id: t.tech.userId, scope_type: "YARD", yard_id: meu.id, created_by: t.tech.userId, updated_by: t.tech.userId },
    });
    const viatura = async (plate: string, base_yard_id: string) =>
      (await h.admin.vehicle.create({ data: { tenant_id: t.tenantId, plate, model: "Guincho", base_yard_id } })).id as string;
    const [minha, emprestada] = [await viatura("RDV1A01", meu.id), await viatura("RDV1B01", alheio.id)];
    const gasto = (vehicleId: string, odometerKm: string) => ({ categoryKey: "fuel", amount: 50, vehicleId, fuelLiters: "5", odometerKm });
    const gravados = () => h.admin.fuelLog.count({ where: { tenant_id: t.tenantId, vehicle_id: emprestada } });

    const reportId = await h.createReport(t, t.tech);
    const recusada = h.itemAction(randomUUID(), reportId, gasto(emprestada, "45"));
    const lote = await h.sync(t.tech, [
      h.itemAction(randomUUID(), reportId, gasto(minha, "10")), recusada, h.itemAction(randomUUID(), reportId, gasto(t.vehicleId, "30")),
    ]);
    assert.deepEqual(lote.map((r) => [r.status, r.errorCode, r.replayed]), [
      ["processed", null, false], ["conflict", "invalid_vehicle_reference", false], ["processed", null, false],
    ], "a recusa fica na ação; as outras do lote entram");
    assert.equal(await gravados(), 0);
    assert.equal(await h.admin.expenseItem.count({ where: { tenant_id: t.tenantId, report_id: reportId } }), 2, "a ação recusada não grava item");

    // Pela rota do relatório, a resposta é a de viatura inexistente.
    const { clientActionId: _chave, ...pedido } = recusada;
    const erro = (payload: Record<string, unknown>) => h.service.addItem(t.tech, reportId, payload).then(
      () => assert.fail("deveria recusar"),
      (e: { statusCode: number; code: string; reason: string; message: string }) => [e.statusCode, e.code, e.reason, e.message],
    );
    assert.deepEqual(await erro(pedido.payload), await erro({ ...pedido.payload, vehicleId: randomUUID() }));
    assert.equal(await gravados(), 0);

    // Viatura emprestada: entra pela OS alcançada em que rodou; com a OS de outra viatura, não.
    const comOs = await h.createReport(t, t.tech, t.workOrderAllowed);
    const naOs = h.itemAction(randomUUID(), comOs, gasto(emprestada, "40"));
    await h.admin.workOrder.update({ where: { id: t.workOrderAllowed }, data: { vehicle_id: minha } });
    assert.equal((await h.sync(t.tech, [naOs]))[0]?.errorCode, "invalid_vehicle_reference");
    await h.admin.workOrder.update({ where: { id: t.workOrderAllowed }, data: { vehicle_id: emprestada } });
    const [aceita] = await h.sync(t.tech, [naOs]);
    assert.deepEqual([aceita?.status, aceita?.replayed], ["processed", false], "a mesma ação vale quando a OS é da viatura");
    assert.equal(await gravados(), 1);

    // Quem passa a alcançar o pátio da viatura reenvia a mesma ação e ela entra.
    await h.admin.userAccessScope.create({
      data: { tenant_id: t.tenantId, user_id: t.tech.userId, scope_type: "YARD", yard_id: alheio.id, created_by: t.tech.userId, updated_by: t.tech.userId },
    });
    assert.equal((await h.sync(t.tech, [recusada]))[0]?.status, "processed");
    assert.equal(await gravados(), 2);
  });

  test("D27-GRUPO-RDV: despesa vinculada à OS alcança a Frota pelo grupo do pátio", async () => {
    const t = await h.seedTenant("rdv-grupo", ["vehicles"]);
    const group = await h.admin.yardGroup.create({ data: { tenant_id: t.tenantId, name: "Grupo do RDV" } });
    const process = await h.admin.impoundProcess.findFirstOrThrow({
      where: { tenant_id: t.tenantId, service_order_id: t.workOrderAllowed },
    });
    const yard = await h.admin.yard.create({
      data: { tenant_id: t.tenantId, branch_id: process.branch_id, yard_group_id: group.id, name: "Pátio do RDV", address: "Endereço sintético" },
    });
    await h.admin.impoundProcess.update({ where: { id: process.id }, data: { yard_id: yard.id } });
    await h.admin.userAccessScope.updateMany({
      where: { tenant_id: t.tenantId, user_id: t.tech.userId },
      data: { scope_type: "YARD_GROUP", branch_id: null, yard_group_id: group.id },
    });
    const reportId = await h.createReport(t, t.tech, t.workOrderAllowed);
    const [result] = await h.sync(t.tech, [
      h.itemAction(randomUUID(), reportId, {
        categoryKey: "damage", amount: 80, vehicleId: t.vehicleId, damageDescription: "Risco",
      }),
    ]);
    assert.equal(result?.status, "processed");
    assert.equal(await h.admin.damage.count({ where: { tenant_id: t.tenantId, work_order_id: t.workOrderAllowed } }), 1);
  });

  test("[CA-06] retry é idempotente e erro reverte item e efeito", async () => {
    const t = await h.seedTenant("t06", ["vehicles"]);
    const reportId = await h.createReport(t, t.tech);
    const action = h.itemAction(randomUUID(), reportId, { categoryKey: "fuel", amount: 70, vehicleId: t.vehicleId, fuelLiters: "7.25", odometerKm: "900" });

    const [first] = await h.sync(t.tech, [action]);
    const [again] = await h.sync(t.tech, [action]);
    assert.equal(first?.status, "processed");
    assert.equal(again?.replayed, true, "o reenvio é replay");
    assert.equal(again?.resultRef, first?.resultRef, "a mesma referência");
    assert.equal(await h.admin.fuelLog.count({ where: { tenant_id: t.tenantId } }), 1, "um único FuelLog");
    assert.equal(await h.admin.expenseItem.count({ where: { tenant_id: t.tenantId } }), 1, "um único item");

    const [stolen] = await h.sync(t.tech2, [action]);
    assert.equal(stolen?.status, "conflict");
    assert.equal(stolen?.errorCode, "action_owned_by_other_actor", "outro ator com a mesma ação conflita");
    assert.equal(await h.admin.fuelLog.count({ where: { tenant_id: t.tenantId } }), 1);

    // Erro DEPOIS do efeito de Frota (falha ao completar o recibo da ação): nada persiste.
    const before = await h.footprint(t.tenantId);
    const faulty = h.faultyService("completeMobileActionReceipt");
    await assert.rejects(
      h.sync(t.tech, [h.itemAction(randomUUID(), reportId, { categoryKey: "damage", amount: 10, vehicleId: t.vehicleId, damageDescription: "Falha injetada" })], faulty),
      /falha injetada/,
    );
    assert.deepEqual(await h.footprint(t.tenantId), before, "item, efeito e recibo revertem juntos");

    // Erro de validação do destino (odômetro não inteiro) também não deixa RDV sem efeito.
    await assert.rejects(
      h.sync(t.tech, [h.itemAction(randomUUID(), reportId, { categoryKey: "fuel", amount: 10, vehicleId: t.vehicleId, fuelLiters: "1", odometerKm: "10.5" })]),
      (error: unknown) => isDomainError(error, 422, "invalid_odometer"),
    );
    assert.deepEqual(await h.footprint(t.tenantId), before, "erro de destino: zero estado parcial");
  });

  test("Manutenção do RDV grava uma ordem concluída e reverte os dois registros se o sync falhar", async () => {
    const t = await h.seedTenant("maintenance-field", ["vehicles"]);
    const other = await h.seedTenant("maintenance-other", ["vehicles"]);
    const reportId = await h.createReport(t, t.tech);
    const payload = { categoryKey: "maintenance", amount: 125.25, vehicleId: t.vehicleId,
      odometerKm: "900", maintenanceDescription: "Conserto de pneu", notes: "Atendimento em campo" };
    const action = h.itemAction(randomUUID(), reportId, payload);
    const [[first], [second]] = await Promise.all([h.sync(t.tech, [action]), h.sync(t.tech, [action])]);
    assert.equal(first?.status, "processed");
    assert.equal(second?.status, "processed");
    assert.equal(first?.resultRef, second?.resultRef);
    assert.equal(Number(first?.replayed) + Number(second?.replayed), 1);
    const item = await h.admin.expenseItem.findFirstOrThrow({ where: { tenant_id: t.tenantId, id: first?.resultRef } });
    const orders = () => h.admin.maintenanceOrder.findMany({ where: { tenant_id: t.tenantId } });
    const [order] = await orders();
    assert.equal((await orders()).length, 1);
    assert.equal(item.fleet_effect_id, order?.id);
    assert.equal(item.fleet_effect_kind, "maintenance_order");
    assert.equal(order?.expense_item_id, item.id);
    assert.equal(order?.status, "concluida");
    assert.equal(order?.type, "corretiva");
    assert.equal(order?.supplier, "Oficina não informada");
    assert.equal(order?.odometer, 900);
    assert.equal(order?.cost?.toNumber(), 125.25);
    assert.equal(order?.completed_at?.toISOString(), item.spent_at.toISOString());
    await assert.rejects(() => h.admin.expenseItem.update({
      where: { id: item.id }, data: { fleet_effect_kind: null },
    }), /expense_items_fleet_effect_pair_check/);

    const [changed] = await h.sync(t.tech, [{ ...action, payload: { ...action.payload, maintenanceDescription: "Troca de pneu" } }]);
    assert.equal(changed?.errorCode, "payload_mismatch");
    assert.equal((await h.sync(t.tech2, [action]))[0]?.errorCode, "action_owned_by_other_actor");
    await h.admin.tenant.update({ where: { id: t.tenantId }, data: { modules: [] } });
    assert.equal((await h.sync(t.tech, [action]))[0]?.replayed, true);
    const withoutFleet = h.itemAction(randomUUID(), reportId, payload);
    const [expenseOnly] = await h.sync(t.tech, [withoutFleet]);
    assert.equal(expenseOnly?.status, "processed");
    await h.admin.tenant.update({ where: { id: t.tenantId }, data: { modules: ["vehicles"] } });
    assert.equal((await h.sync(t.tech, [withoutFleet]))[0]?.replayed, true);
    assert.equal((await orders()).length, 1);

    const before = await h.footprint(t.tenantId);
    const sendChange = (changes: Partial<typeof payload>, service = h.service) =>
      h.sync(t.tech, [h.itemAction(randomUUID(), reportId, { ...payload, ...changes })], service);
    for (const service of [h.service, h.adminService]) {
      await assert.rejects(() => sendChange({ vehicleId: other.vehicleId }, service), (error: unknown) => isDomainError(error, 404, "not_found"));
    }
    await assert.rejects(() => sendChange({ odometerKm: "899" }), (error: unknown) => isDomainError(error, 422, "odometer_regressive"));
    await assert.rejects(() => sendChange({}, h.faultyService("completeMobileActionReceipt")), /falha injetada/);
    assert.deepEqual(await h.footprint(t.tenantId), before);
    assert.equal((await orders()).length, 1);
    assert.equal(await h.admin.financialTitle.count({
      where: { tenant_id: t.tenantId, source_type: "maintenance_order", source_id: order?.id },
    }), 0);
  });

  test("J1-2A · PostgreSQL preserva item, total e custo em centavos inteiros", async () => {
    const t = await h.seedTenant("maintenance-cents", ["vehicles"]);
    const admin: PrismaClient = h.admin;
    const reportId = await h.createReport(t, t.tech);
    const payload = { categoryKey: "maintenance", maintenanceDescription: "Reparo", vehicleId: t.vehicleId };
    const body = { ...payload, spentAt: "2026-12-18T10:00:00.000Z" };
    const original = await h.footprint(t.tenantId);
    const error = { statusCode: 400, reason: "fractional_cent", message: /centavos inteiros/ };

    await assert.rejects(() => h.sync(t.tech, [h.itemAction(randomUUID(), reportId, { ...payload, amount: 12.345 })]), error);
    await assert.rejects(() => h.service.addItem(t.tech, reportId, { ...body, amount: "12.345" }), error);
    assert.deepEqual(await h.footprint(t.tenantId), original);
    assert.equal(await admin.maintenanceOrder.count({ where: { tenant_id: t.tenantId } }), 0);
    const unchanged = await admin.expenseReport.findUniqueOrThrow({
      where: { tenant_id_id: { tenant_id: t.tenantId, id: reportId } },
    });
    assert.equal(unchanged.total_amount.toString(), "0");

    await h.service.addItem(t.tech, reportId, { ...body, amount: 0.1 });
    const [synced] = await h.sync(t.tech, [h.itemAction(randomUUID(), reportId, { ...payload, amount: 0.2 })]);
    assert.equal(synced?.status, "processed");
    const report = await admin.expenseReport.findUniqueOrThrow({
      where: { tenant_id_id: { tenant_id: t.tenantId, id: reportId } },
      include: { items: { orderBy: { amount: "asc" } } },
    });
    const orders = await admin.maintenanceOrder.findMany({
      where: { tenant_id: t.tenantId }, orderBy: { cost: "asc" },
    });
    assert.deepEqual(report.items.map((item) => item.amount.toString()), ["0.1", "0.2"]);
    assert.equal(report.total_amount.toString(), "0.3");
    assert.deepEqual(orders.map((order) => order.cost?.toString()), ["0.1", "0.2"]);
    assert.deepEqual(orders.map((order) => order.expense_item_id), report.items.map((item) => item.id));
  });

  // A-970-02 (EMENDA A-970-02 do plano) — o abastecimento do RDV passa pelo serviço de Frota e herda a RN-ABA-05.
  test("[CA-02] odômetro regressivo pelo RDV é recusado como na Frota (RN-ABA-05, A-970-02)", async () => {
    const t = await h.seedTenant("t02-odo", ["vehicles"]);
    const reportId = await h.createReport(t, t.tech);
    const [first] = await h.sync(t.tech, [
      h.itemAction(randomUUID(), reportId, { categoryKey: "fuel", amount: 100, vehicleId: t.vehicleId, fuelLiters: "10", odometerKm: "1000" }),
    ]);
    assert.equal(first?.status, "processed", JSON.stringify(first));

    const before = await h.footprint(t.tenantId);
    await assert.rejects(
      h.sync(t.tech, [
        h.itemAction(randomUUID(), reportId, { categoryKey: "fuel", amount: 100, vehicleId: t.vehicleId, fuelLiters: "10", odometerKm: "500" }),
      ]),
      (error: unknown) => isDomainError(error, 422, "odometer_regressive")
        && (error as { code?: unknown }).code === "FUEL_LOG_INVALID",
      "odômetro menor que o anterior → 422 odometer_regressive, o mesmo código da Frota",
    );
    assert.deepEqual(await h.footprint(t.tenantId), before, "nada do item regressivo persiste");
    const odometers = (await h.admin.fuelLog.findMany({ where: { tenant_id: t.tenantId }, select: { odometer: true } }))
      .map((row: { odometer: number }) => row.odometer);
    assert.deepEqual(odometers, [1000], "só o primeiro abastecimento existe");

    // Igual ao anterior é aceito (a regra é "não menor").
    const [same] = await h.sync(t.tech, [
      h.itemAction(randomUUID(), reportId, { categoryKey: "fuel", amount: 100, vehicleId: t.vehicleId, fuelLiters: "10", odometerKm: "1000" }),
    ]);
    assert.equal(same?.status, "processed", JSON.stringify(same));
  });
}

function isDomainError(error: unknown, statusCode: number, reason: string): boolean {
  return typeof error === "object" && error !== null
    && (error as { statusCode?: unknown }).statusCode === statusCode
    && (error as { reason?: unknown }).reason === reason;
}

async function bootstrap(connection: string) {
  const [{ createPrismaClient }, prismaRepositoryModule, serviceModule] = await Promise.all([
    import("../src/database/pg-connection.js"),
    import("../src/modules/expense-management/expense-management-prisma.repository.js"),
    import("../src/modules/expense-management/expense-management.service.js"),
  ]);
  const RlsRepository = prismaRepositoryModule.RlsPrismaExpenseManagementRepository;
  const Service = serviceModule.ExpenseManagementService as any;

  // Fábrica do repositório (sessão em UTC), nunca o adaptador construído à mão (catraca G3).
  const admin = createPrismaClient(connection) as any;
  await assertApplicationNamePropagated(admin, applicationName);
  const role: EphemeralRole = await createEphemeralRole(admin, connection);
  const roleClient = role.client as any;
  const repository = new RlsRepository(roleClient);
  const service = new Service(repository);
  const adminService = new Service(new RlsRepository(admin));
  const tenantIds: string[] = [];

  class FaultyRepository extends RlsRepository {
    constructor(client: PrismaClient, private readonly failOn: string) {
      super(client);
    }

    override withSyncTransaction<T>(tenantId: string, work: (repository: any) => Promise<T>): Promise<T> {
      return super.withSyncTransaction(tenantId, (inner: any) =>
        work(new Proxy(inner, {
          get: (object, property, receiver) => {
            const value = Reflect.get(object, property, receiver);
            if (property === this.failOn && typeof value === "function") {
              return async () => {
                throw new Error("falha injetada depois do efeito");
              };
            }
            return typeof value === "function" ? value.bind(object) : value;
          },
        })),
      );
    }
  }

  const suffix = () => `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const actorOf = (tenantId: string, userId: string): Actor => ({ tenantId, userId, roles: [], permissions: [...TECH] });

  async function sync(actor: Actor, actions: unknown[], target: any = service): Promise<SyncResult[]> {
    return (await target.syncExpenseActions(actor, { actions })).results as SyncResult[];
  }

  return {
    admin,
    roleClient,
    repository,
    service,
    adminService,
    sync,
    faultyService: (method: string) => new Service(new FaultyRepository(roleClient, method)),
    itemAction(clientActionId: string, reportId: string, overrides: Record<string, unknown>) {
      return { clientActionId, type: "expense_item.create", payload: { reportId, spentAt: "2026-12-18T10:00:00.000Z", ...overrides } };
    },
    async seedTenant(tag: string, modules: string[]) {
      const marca = `${tag}-${suffix()}`;
      const tenant = await admin.tenant.create({ data: { name: `Frota RDV ${marca}`, slug: `frota-rdv-${marca}`, modules } });
      tenantIds.push(tenant.id);
      const user = (name: string) => admin.user.create({ data: { tenant_id: tenant.id, name, email: `${name}-${marca}@example.invalid` } });
      const u1 = await user("tec1");
      const u2 = await user("tec2");
      const vehicle = await admin.vehicle.create({ data: { tenant_id: tenant.id, plate: `FRT${Math.floor(Math.random() * 9000 + 1000)}`, model: "Guincho" } });
      const branch = async (code: string) =>
        (await admin.$queryRawUnsafe(`INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, $2, $3) RETURNING id`, tenant.id, `Filial ${code}`, code))[0].id as string;
      const branchAllowed = await branch(`A-${marca}`);
      const branchDenied = await branch(`D-${marca}`);
      const profile = (await admin.$queryRawUnsafe(
        `INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT') RETURNING id`,
        tenant.id, `Perfil ${marca}`,
      ))[0].id as string;
      const workOrder = async (code: string, branchId: string) => {
        const wo = await admin.workOrder.create({ data: { tenant_id: tenant.id, code: `WO-${code}-${marca}`, title: "OS Frota RDV", customer_name: "Cliente", status: "in_progress" } });
        await admin.$executeRawUnsafe(
          `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head, service_order_id, branch_id)
           VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Sem id', 'ACTIVE_CUSTODY', now(), 0, NULL, $3::uuid, $4::uuid)`,
          tenant.id, profile, wo.id, branchId,
        );
        return wo.id as string;
      };
      const workOrderAllowed = await workOrder("ok", branchAllowed);
      const workOrderDenied = await workOrder("no", branchDenied);
      for (const u of [u1, u2]) {
        await admin.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: u.id, scope_type: "BRANCH", branch_id: branchAllowed, created_by: u.id, updated_by: u.id } });
      }
      return {
        tenantId: tenant.id as string,
        userId: u1.id as string,
        vehicleId: vehicle.id as string,
        workOrderAllowed,
        workOrderDenied,
        tech: actorOf(tenant.id, u1.id),
        tech2: actorOf(tenant.id, u2.id),
      };
    },
    async createReport(t: { tenantId: string }, actor: Actor, workOrderId?: string): Promise<string> {
      const [result] = await sync(actor, [{
        clientActionId: randomUUID(),
        type: "expense_report.create",
        payload: { periodStart: "2026-12-01", periodEnd: "2026-12-31", origin: "field", cost_center: "Operacao", advanceAmount: 0, ...(workOrderId ? { workOrderId } : {}) },
      }]);
      assert.equal(result?.status, "processed", `relatório: ${JSON.stringify(result)}`);
      return result!.resultRef!;
    },
    async footprint(tenantId: string) {
      const rows = (await admin.$queryRaw`
        SELECT
          (SELECT count(*)::int FROM expense_items WHERE tenant_id = ${tenantId}::uuid) AS items,
          (SELECT count(*)::int FROM fuel_logs WHERE tenant_id = ${tenantId}::uuid) AS fuel_logs,
          (SELECT count(*)::int FROM financial_titles WHERE tenant_id = ${tenantId}::uuid AND source_type = 'fuel_log') AS fuel_titles,
          (SELECT count(*)::int FROM stock_movements WHERE tenant_id = ${tenantId}::uuid AND source_type = 'fuel_log') AS fuel_stock,
          (SELECT count(*)::int FROM damages WHERE tenant_id = ${tenantId}::uuid) AS damages,
          (SELECT count(*)::int FROM mobile_action_receipts WHERE tenant_id = ${tenantId}::uuid) AS receipts,
          (SELECT count(*)::int FROM expense_events WHERE tenant_id = ${tenantId}::uuid) AS events
      `) as Array<Record<string, number>>;
      return rows[0];
    },
    async checklistFootprint(tenantId: string) {
      const rows = (await admin.$queryRaw`
        SELECT
          (SELECT count(*)::int FROM checklist_runs WHERE tenant_id = ${tenantId}::uuid) AS runs,
          (SELECT count(*)::int FROM checklist_run_answers WHERE tenant_id = ${tenantId}::uuid) AS answers
      `) as Array<Record<string, number>>;
      return rows[0];
    },
    async close(): Promise<void> {
      try {
        for (const tenantId of tenantIds) {
          for (const table of [
            "damage_attachments", "expense_receipts", "expense_events", "mobile_action_receipts", "maintenance_orders", "expense_items", "expense_reports",
            "fuel_logs", "damages", "impound_processes", "user_access_scopes", "work_orders", "jurisdiction_profiles", "vehicles", "yards", "yard_groups", "branches",
            "expense_policies", "users",
          ]) {
            await admin.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
          }
          await admin.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
        }
      } finally {
        await role.drop();
        await admin.$disconnect();
      }
    },
  };
}

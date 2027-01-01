import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { seedVehicleType, withSeededVehicleType } from "./helpers/tipo-de-veiculo-db.js";

// B-LEG-M12-12b — drill da migração aditiva dos dados da remoção manual (lacre, nº do motor, hora do chamado e
// da chegada, km só ida, cidades de origem e destino). O guard de transação (scripts/migration-transaction-guard.mjs)
// exige este nome citado num drill. A parte estática roda sempre; a parte com banco roda sobre a base que a CI
// migrou (DATABASE_URL), pelo caminho de produção (ImpoundService + repositório Prisma), com teardown escopado.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261204120000_add_impound_manual_removal_fields";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

const COLUMNS = [
  ["seal_number", "text"],
  ["engine_number", "text"],
  ["removal_called_time", "text"],
  ["removal_arrival_time", "text"],
  ["removal_distance_km", "numeric"],
  ["removal_origin_city", "text"],
  ["removal_destination_city", "text"],
] as const;

const CHECKS = [
  "impound_processes_called_time_format_ck",
  "impound_processes_arrival_time_format_ck",
  "impound_processes_distance_nonnegative_ck",
] as const;

test("B-LEG-M12-12b: migração dos dados da remoção é aditiva, transacional e só com colunas anuláveis", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(executable.filter((line) => /^(BEGIN|COMMIT|START TRANSACTION|END|ROLLBACK)\b/i.test(line.trim())).length, 2);
  for (const [column] of COLUMNS) {
    assert.match(sql, new RegExp(`ADD COLUMN "${column}" (TEXT|NUMERIC\\(12, 3\\))[,;]`), `coluna ${column}`);
  }
  for (const check of CHECKS) assert.match(sql, new RegExp(`ADD CONSTRAINT "${check}"`));
  // O que cada CHECK exige (a mesma regra do servidor: hh:mm de 00:00 a 23:59; km nunca negativo).
  for (const column of ["removal_called_time", "removal_arrival_time"]) {
    assert.ok(sql.includes(`CHECK ("${column}" IS NULL OR "${column}" ~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$')`), `CHECK de ${column}`);
  }
  assert.ok(sql.includes(`CHECK ("removal_distance_km" IS NULL OR "removal_distance_km" >= 0)`), "CHECK do km");
  assert.doesNotMatch(sql, /NOT NULL/i, "nenhuma coluna nova obriga valor nos processos que já existem");
  assert.doesNotMatch(sql, /\bDEFAULT\b/i);
  assert.doesNotMatch(sql, /\bDROP\b/i);
  assert.doesNotMatch(sql, /\bALTER COLUMN\b/i);
  assert.doesNotMatch(sql, /\bUPDATE\b|\bDELETE\s+FROM\b|\bTRUNCATE\b/i);
});

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M12-12b: drill com banco exige DATABASE_URL", { skip: "Defina DATABASE_URL para a parte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  test("B-LEG-M12-12b: no banco migrado as colunas existem, anuláveis, e os CHECKs recusam hora e km inválidos", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
    const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
    const admin = createPrismaClient(connectionString);
    const tenantsCriados: string[] = [];
    try {
      const colunas = await admin.$queryRawUnsafe<{ column_name: string; data_type: string; is_nullable: string }[]>(
        `SELECT column_name, data_type, is_nullable FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'impound_processes' AND column_name = ANY($1::text[])
          ORDER BY column_name`,
        COLUMNS.map(([column]) => column),
      );
      assert.deepEqual(
        colunas.map((row) => [row.column_name, row.data_type, row.is_nullable]),
        [...COLUMNS].map(([column, type]) => [column, type, "YES"]).sort((x, y) => x[0].localeCompare(y[0])),
      );
      const checks = await admin.$queryRawUnsafe<{ conname: string }[]>(
        `SELECT conname FROM pg_constraint WHERE conrelid = 'impound_processes'::regclass AND contype = 'c' AND conname = ANY($1::text[]) ORDER BY conname`,
        [...CHECKS],
      );
      assert.deepEqual(checks.map((row) => row.conname), [...CHECKS].sort());

      const marca = randomUUID().slice(0, 8);
      const tenant = await admin.tenant.create({ data: { name: `M12-12b ${marca}`, slug: `m12-12b-${marca}` } });
      await seedVehicleType(admin, tenant.id);
      tenantsCriados.push(tenant.id);
      const user = await admin.user.create({ data: { tenant_id: tenant.id, name: "M12-12b", email: `m12-12b-${marca}@example.com` } });
      const profile = await admin.jurisdictionProfile.create({
        data: {
          tenant_id: tenant.id,
          name: `Perfil ${marca}`,
          scope: "PUBLIC_AGREEMENT",
          owner_notif_days: 5,
          notice_edict_day: 10,
          auction_eligible_day: 60,
          auction_edict_business_days: 15,
          daily_model: "ROLLING_24H",
          daily_cap: "SIX_MONTHS",
          release_requirements: [],
        },
      });
      const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant.id);
      const yard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: branchId, name: `Pátio ${marca}`, address: "Rua Sintética, 1" } });
      const setor = await admin.branch.create({ data: { tenant_id: tenant.id, name: "Setor Sintético", code: `S-${marca}`, kind: "SETOR" } });
      const uop = await admin.authorityUnit.create({ data: { tenant_id: tenant.id, name: "UOP Sintética", kind: "UOP", default_yard_id: yard.id } });

      const actor = {
        tenantId: tenant.id,
        userId: user.id,
        roles: ["manager"],
        permissions: ["impound:read", "impound:create"],
      };
      const service = new ImpoundService(new RlsPrismaImpoundRepository(admin));
      const criado = await service.create(actor as never, withSeededVehicleType(actor, {
        profile_id: profile.id,
        origin_authority: "Autoridade solicitante",
        vehicle_plate: "ABC1D23",
        vehicle_brand: "Fabricante",
        owner_name: "Proprietario de teste",
        vehicle_model: "Modelo",
        vehicle_color: "Cor",
        removal_document_number: "REM-0001",
        yard_id: yard.id,
        branch_id: setor.id,
        seal_number: "LAC-001",
        engine_number: "MOT-001",
        removal_called_time: "23:50",
        removal_arrival_time: "00:20",
        removal_distance_km: "18,750",
        removal_origin_city: "Cidade Origem/UF",
        removal_destination_city: "Cidade Destino/UF",
      }));
      const lido = await service.get(actor as never, criado.id);
      assert.deepEqual(
        [lido.sealNumber, lido.engineNumber, lido.removalCalledTime, lido.removalArrivalTime, lido.removalDistanceKm, lido.removalOriginCity, lido.removalDestinationCity],
        ["LAC-001", "MOT-001", "23:50", "00:20", "18.75", "Cidade Origem/UF", "Cidade Destino/UF"],
        "o banco devolve o que a entrada gravou (a remoção pode atravessar a meia-noite)",
      );
      assert.deepEqual([lido.branchName, lido.uopName], ["Setor Sintético", "UOP Sintética"]);
      const filtrados = await service.list(actor as never, { branch_id: setor.id, uop_id: uop.id });
      assert.deepEqual(filtrados.items.map((item) => [item.id, item.branchName, item.uopName]), [[criado.id, "Setor Sintético", "UOP Sintética"]]);
      assert.equal((await service.list(actor as never, { branch_id: randomUUID() })).total, 0);

      for (const [coluna, valor] of [["removal_called_time", "25:00"], ["removal_arrival_time", "9h40"], ["removal_distance_km", "-1"]] as const) {
        await assert.rejects(
          () => admin.$executeRawUnsafe(`UPDATE impound_processes SET ${coluna} = $1${coluna === "removal_distance_km" ? "::numeric" : ""} WHERE id = $2::uuid`, valor, criado.id),
          (error: unknown) => /23514|check constraint/i.test(String((error as { message?: string }).message ?? error)),
          `o CHECK recusa ${coluna} = ${valor}`,
        );
      }
    } finally {
      const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
      for (const tenantId of tenantsCriados) {
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          for (const tabela of ["custody_events", "impound_outbox_events", "third_party_vehicle_identities", "impound_processes", "vehicle_types", "audit_logs", "authority_units", "branches", "yards", "jurisdiction_profiles"]) {
            await tx.$executeRawUnsafe(`DELETE FROM ${tabela} WHERE tenant_id = $1::uuid`, tenantId);
          }
          await tx.$executeRawUnsafe(`DELETE FROM users WHERE tenant_id = $1::uuid`, tenantId);
          await tx.$executeRawUnsafe(`DELETE FROM branches WHERE tenant_id = $1::uuid`, tenantId);
          await tx.$executeRawUnsafe(`DELETE FROM tenants WHERE id = $1::uuid`, tenantId);
        });
      }
      await admin.$disconnect();
    }
  });
}

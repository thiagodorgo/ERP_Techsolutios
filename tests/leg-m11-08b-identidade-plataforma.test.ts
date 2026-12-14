// B-LEG-M11-08b — T-T16: a identidade de plataforma não lê o acervo de uma organização, mesmo herdando o catálogo
// inteiro; o administrador da organização vê o destino da migração (Q-08B-1 = A). Regressão: verde na main.
import assert from "node:assert/strict";
import test from "node:test";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { LegacyArchiveError, LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import {
  FakeLegacyArchivePeopleRepository,
  FakeLegacyArchiveRepository,
  historicalRecord,
  memoryApprovalService,
} from "./legacy-archive-test-support.js";

const TENANT = "10000000-0000-4000-8000-000000000816";
const USER = "20000000-0000-4000-8000-000000000816";

function fixture() {
  const repository = new FakeLegacyArchiveRepository();
  repository.records = [
    historicalRecord({
      id: "30000000-0000-4000-8000-000000000816", tenant_id: TENANT, source_table: "usuarios",
      payload_schema_version: "usuarios@1", payload: { us_id: 1, us_nome: "Pessoa sintética", us_status: "S" },
    }),
  ];
  return new LegacyArchiveService(repository, async () => memoryApprovalService(), undefined, new FakeLegacyArchivePeopleRepository(repository));
}

function actorOf(role: string) {
  const permissions = (ROLE_PERMISSIONS as Record<string, readonly string[]>)[role];
  assert.ok(permissions && permissions.length > 0, `${role} tem permissões no catálogo`);
  return { tenantId: TENANT, userId: USER, roles: [role], permissions: [...permissions] } as never;
}

const forbidden = (error: unknown) =>
  error instanceof LegacyArchiveError && error.statusCode === 403 && error.reason === "platform_identity_forbidden";

test("T-T16 administradores de plataforma recebem 403 no acervo; o da organização vê o destino", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const service = fixture();
  for (const role of ["super_admin", "platform_admin"]) {
    const perms = (ROLE_PERMISSIONS as Record<string, readonly string[]>)[role]!;
    for (const key of ["legacy_archive:read", "legacy_archive:read_people"]) {
      assert.ok(perms.includes(key), `${role} herda ${key} pelo catálogo`);
    }
    await assert.rejects(service.summary(actorOf(role), { screen: "people" }), forbidden, `${role} no resumo`);
    await assert.rejects(service.list(actorOf(role), { screen: "people", sourceTable: "usuarios", limit: 50 } as never), forbidden, `${role} na lista`);
  }
  const summary = await service.summary(actorOf("tenant_admin"), { screen: "people" });
  assert.ok(summary.people, "tenant_admin recebe o bloco de pessoas");
  assert.ok(summary.people.destination, "tenant_admin vê o destino da migração");
});

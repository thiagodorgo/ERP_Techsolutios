import "dotenv/config";

// B-LEG-M12-01b-G0 (EMENDA E-GLOBAL do plano B-LEG-M12-01): o catálogo geográfico GLOBAL (tenant_id NULL) só é
// criado pelo escritor de plataforma `ensureGlobalGeographicCatalog`, numa transação SEM GUC de organização; a
// sessão de uma organização só LÊ o global. Tudo o que se mede roda sob um papel efêmero NOSUPERUSER NOBYPASSRLS;
// o cliente privilegiado só semeia organizações, tira o md5 e limpa. Versão única por execução: as suítes irmãs
// que rodam no mesmo banco nunca são tocadas (toda escrita e toda conferência filtram por ela).
// [T-EG-A] sessão da organização não cria nem altera global (+ o limite do modelo, errata R1 da crit5m1201);
// [T-EG-B] o escritor grava, é idempotente e falha fechado (o caso "dentro de withTenantRls" recebe o `tx`, R3);
// [T-EG-C] B não vê nem altera a linha própria de A; [T-EG-D] a política de INSERT, por igualdade ao literal (R4).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const V = (tag: string): string => `g0-${tag}-${RUN}`;
const GLOBAL_INSERT_CHECK =
  "(((tenant_id IS NULL) AND (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text) IS NULL)) OR (tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid))";
const READ_QUAL = "((tenant_id IS NULL) OR (tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid))";
const OWN_ONLY = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";

const row = (version: string, code: string, name: string, extra: Record<string, unknown> = {}) => ({
  kind: code.length === 2 ? ("UF" as const) : ("MUNICIPIO" as const), code, name, uf: "ZZ", version, isAttended: false, ...extra,
});
const errText = (error: unknown): string => {
  const e = error as { message?: string; code?: unknown; meta?: unknown; cause?: unknown };
  return [e?.message, String(e?.code ?? ""), JSON.stringify(e?.meta ?? null), String((e?.cause as { message?: string })?.message ?? "")].join(" ");
};
const RLS_DENIED = (error: unknown): boolean => /42501|row-level security/i.test(errText(error));
const reasonIs = (reason: string) => (error: unknown): boolean => (error as { reason?: string }).reason === reason;

describe("B-LEG-M12-01b-G0 — catálogo geográfico global só pelo escritor de plataforma", { skip: !url && "sem DATABASE_URL" }, () => {
  let admin: PrismaClient;
  let role: EphemeralRole;
  let tenantA = "";
  let tenantB = "";
  let rls: typeof import("../src/database/rls.js");

  const writer = async () => import("../src/modules/registry/geographic-codes/geographic-catalog-platform.writer.js");
  const md5 = async (where: string, ...args: unknown[]): Promise<string> => {
    const [r] = await admin.$queryRawUnsafe<Array<{ h: string | null; n: bigint }>>(
      `SELECT md5(string_agg(id::text||kind||code||name||coalesce(uf,'')||version||is_attended::text, ',' ORDER BY id)) AS h, count(*) AS n FROM geographic_codes WHERE ${where}`,
      ...args,
    );
    return `${r!.n}:${r!.h ?? ""}`;
  };
  const asTenant = <T>(tenantId: string, fn: (tx: PrismaClient) => Promise<T>): Promise<T> =>
    rls.withTenantRls(role.client, tenantId, (tx) => fn(tx as unknown as PrismaClient));

  before(async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    rls = await import("../src/database/rls.js");
    admin = createPrismaClient(url!);
    role = await createEphemeralRole(admin, url!);
    const [attrs] = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", role.roleName);
    assert.deepEqual(attrs, { rolsuper: false, rolbypassrls: false }, "o que se mede roda sem superusuário e sem BYPASSRLS");
    tenantA = (await admin.tenant.create({ data: { name: `G0 A ${RUN}`, slug: `g0-a-${RUN}` } })).id;
    tenantB = (await admin.tenant.create({ data: { name: `G0 B ${RUN}`, slug: `g0-b-${RUN}` } })).id;
  });

  after(async () => {
    if (!admin) return;
    await admin.$executeRawUnsafe("DELETE FROM geographic_codes WHERE version LIKE $1", `g0-%-${RUN}`);
    await admin.$executeRawUnsafe("DELETE FROM tenants WHERE id = ANY($1::uuid[])", [tenantA, tenantB].filter(Boolean));
    await role?.drop();
    await admin.$disconnect();
  });

  it("sessão da organização não cria nem altera código geográfico global", async () => {
    const v = V("a");
    const { ensureGlobalGeographicCatalog } = await writer();
    await ensureGlobalGeographicCatalog(role.client, [row(v, "9900001", "Global Um"), row(v, "99", "Estado Z")]);
    const before = await md5("tenant_id IS NULL AND version = $1", v);
    const ins = (tail: string, code = "9900003") => (tx: PrismaClient) => tx.$executeRawUnsafe(
      `INSERT INTO geographic_codes (tenant_id, kind, code, name, uf, version, is_attended) VALUES (NULL, 'MUNICIPIO', $1, 'Trocado', 'ZZ', $2, false) ${tail}`, code, v);
    await assert.rejects(asTenant(tenantA, ins("")), RLS_DENIED, "INSERT de global NOVO na sessão de A");
    await assert.rejects(asTenant(tenantA, ins("ON CONFLICT (kind, code, version) WHERE tenant_id IS NULL DO UPDATE SET name = EXCLUDED.name", "9900001")), RLS_DENIED);
    assert.equal(await asTenant(tenantA, (tx) => tx.$executeRawUnsafe("UPDATE geographic_codes SET name = 'Trocado' WHERE tenant_id IS NULL AND version = $1", v)), 0);
    await assert.rejects(asTenant(tenantA, ins("ON CONFLICT (kind, code, version) WHERE tenant_id IS NULL DO NOTHING", "9900001")), RLS_DENIED);
    const { GeographicCodeService } = await import("../src/modules/registry/geographic-codes/geographic-code.service.js");
    const { RlsPrismaGeographicCodeRepository } = await import("../src/modules/registry/geographic-codes/geographic-code-prisma.repository.js");
    const service = new GeographicCodeService(new RlsPrismaGeographicCodeRepository(role.client));
    const actorA = { tenantId: tenantA, userId: randomUUID(), roles: ["tenant_admin"] as never, permissions: ["geographic:manage"] as never };
    await assert.rejects(
      service.importCatalog(actorA, { municipalities: [{ code: "9900004", name: "Via import", uf: "ZZ" }], ufs: [], attendedCities: [], attendedUfs: [], version: v } as never),
      (error: unknown) => (error as { statusCode?: number }).statusCode === 403 && reasonIs("platform_role_required")(error),
    );
    assert.equal(await md5("tenant_id IS NULL AND version = $1", v), before, "o global de antes segue idêntico");
    // Errata R1 (crit5m1201 §1-§2): a política vale na fronteira de confiança do app. Quem roda `set_config` vazio
    // dentro da própria transação passa a ser "sem organização" — limite do modelo (o RLS confia no GUC que o app
    // define; nenhum caminho do runtime faz isso, §2a). O teste REGISTRA o comportamento e desfaz; não promete recusa.
    const vR1 = V("r1");
    const cleared = await asTenant(tenantA, async (tx) => {
      await tx.$executeRawUnsafe("SELECT set_config('app.current_tenant_id', '', true)");
      return tx.$executeRawUnsafe(
        "INSERT INTO geographic_codes (tenant_id, kind, code, name, uf, version, is_attended) VALUES (NULL, 'MUNICIPIO', '9900005', 'R1', 'ZZ', $1, false)", vR1);
    }).then((n) => n, (error: unknown) => `erro: ${errText(error)}`);
    assert.equal(cleared, 1, "R1 registrado: GUC esvaziado pelo próprio SQL da transação = sem organização (limite do modelo)");
    await admin.$executeRawUnsafe("DELETE FROM geographic_codes WHERE version = $1", vR1);
  });

  it("escritor de plataforma grava o catálogo global, é idempotente e falha fechado", async () => {
    const v = V("b");
    const { ensureGlobalGeographicCatalog } = await writer();
    const rows = [row(v, "9900021", "Global A"), row(v, "9900022", "Global B"), row(v, "98", "Estado Y", { uf: "YY" })];
    assert.deepEqual(await ensureGlobalGeographicCatalog(role.client, rows), { inserted: 3, unchanged: 0 });
    const m1 = await md5("tenant_id IS NULL AND version = $1", v);
    assert.deepEqual(await ensureGlobalGeographicCatalog(role.client, rows), { inserted: 0, unchanged: 3 });
    assert.equal(await md5("tenant_id IS NULL AND version = $1", v), m1);
    const novo = row(v, "9900023", "Novo na mesma carga");
    await assert.rejects(ensureGlobalGeographicCatalog(role.client, [novo, row(v, "9900021", "Nome divergente")]), reasonIs("geographic_global_catalog_divergent"));
    await assert.rejects(ensureGlobalGeographicCatalog(role.client, [novo, row(v, "9900022", "Global B", { uf: "XX" })]), reasonIs("geographic_global_catalog_divergent"));
    assert.equal(await md5("tenant_id IS NULL AND version = $1", v), m1, "a divergência desfaz a carga inteira, inclusive a linha nova");
    // Errata R3: o escritor recebe o MESMO `tx` da transação da organização (o GUC é local à transação).
    await assert.rejects(asTenant(tenantA, (tx) => ensureGlobalGeographicCatalog(tx, [novo])), reasonIs("geographic_platform_writer_in_tenant_context"));
    await assert.rejects(ensureGlobalGeographicCatalog(role.client, [novo, row(v, "9900024", "Com org", { tenantId: tenantA })]), reasonIs("geographic_platform_writer_tenant_row"));
    await assert.rejects(ensureGlobalGeographicCatalog(role.client, [row(v, "9900025", "Atendida", { isAttended: true })]), reasonIs("geographic_platform_writer_tenant_row"));
    assert.equal(await md5("tenant_id IS NULL AND version = $1", v), m1);
    assert.equal(await md5("tenant_id IS NOT NULL AND version = $1", v), "0:", "nenhuma linha de organização nasceu");
  });

  it("organização B não vê nem altera a linha geográfica própria de A", async () => {
    const v = V("c");
    const { ensureGlobalGeographicCatalog } = await writer();
    await ensureGlobalGeographicCatalog(role.client, [row(v, "9900031", "Global C")]);
    const { GeographicCodeService } = await import("../src/modules/registry/geographic-codes/geographic-code.service.js");
    const { RlsPrismaGeographicCodeRepository } = await import("../src/modules/registry/geographic-codes/geographic-code-prisma.repository.js");
    const service = new GeographicCodeService(new RlsPrismaGeographicCodeRepository(role.client));
    const actor = (tenantId: string) => ({ tenantId, userId: randomUUID(), roles: ["tenant_admin"] as never, permissions: ["geographic:manage"] as never });
    const own = await service.create(actor(tenantA), { kind: "MUNICIPIO", code: "9900032", name: "Atendida de A", uf: "ZZ", version: v });
    assert.equal(own.tenantId, tenantA);
    const ownMd5 = await md5("tenant_id = $1::uuid AND version = $2", tenantA, v);
    const seenByB = await asTenant(tenantB, (tx) => tx.$queryRawUnsafe<Array<{ tenant_id: string | null }>>(
      "SELECT tenant_id::text AS tenant_id FROM geographic_codes WHERE version = $1", v));
    assert.deepEqual(seenByB, [{ tenant_id: null }], "B só vê o global");
    assert.equal(await asTenant(tenantB, (tx) => tx.$executeRawUnsafe("UPDATE geographic_codes SET name = 'B mexeu' WHERE id = $1::uuid", own.id)), 0);
    await assert.rejects(service.get(actor(tenantB), own.id), (error: unknown) => (error as { statusCode?: number }).statusCode === 404);
    assert.equal(await md5("tenant_id = $1::uuid AND version = $2", tenantA, v), ownMd5);
  });

  it("política de INSERT geográfica tem nome e definição integral endurecida", async () => {
    const policies = await admin.$queryRawUnsafe<Array<{ policyname: string; cmd: string; permissive: string; roles: string[]; qual: string | null; with_check: string | null }>>(
      "SELECT policyname, cmd, permissive, roles::text[] AS roles, qual, with_check FROM pg_policies WHERE schemaname = 'public' AND tablename = 'geographic_codes' ORDER BY policyname");
    const norm = (text: string | null) => (text === null ? null : text.replace(/\s+/g, " ").trim());
    assert.deepEqual(policies.map((p) => ({ ...p, qual: norm(p.qual), with_check: norm(p.with_check) })), [
      { policyname: "geographic_codes_read", cmd: "SELECT", permissive: "PERMISSIVE", roles: ["public"], qual: READ_QUAL, with_check: null },
      { policyname: "geographic_codes_tenant_insert", cmd: "INSERT", permissive: "PERMISSIVE", roles: ["public"], qual: null, with_check: GLOBAL_INSERT_CHECK },
      { policyname: "geographic_codes_tenant_update", cmd: "UPDATE", permissive: "PERMISSIVE", roles: ["public"], qual: OWN_ONLY, with_check: OWN_ONLY },
    ]);
  });
});

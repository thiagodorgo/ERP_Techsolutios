import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { PartyAddressService } from "../src/modules/parties/party-address.service.js";
import { withPersonalReadLog } from "../src/modules/parties/party-personal-read-log.js";
import { toPartyDto } from "../src/modules/parties/party.dto.js";
import { buildPrismaPartyService, RlsPrismaPartyRepository } from "../src/modules/parties/party-prisma.repository.js";
import type { PartyRepository } from "../src/modules/parties/party.repository.js";
import { PartyService } from "../src/modules/parties/party.service.js";
import { PartyAccessLogError, PartyError, type PartyActor } from "../src/modules/parties/party.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ADDRESS = { street: "Rua Nova", number: "200", neighborhood: "Centro", city: "São Paulo", state: "SP", postal_code: "01001000", source: "operator" };

if (!connectionString) {
  test("B-LEG-M08-05P endereço Prisma exige DATABASE_URL e CREATE DATABASE", { skip: "PostgreSQL indisponível." });
} else {
  let admin: any;
  let db: any;
  let role: EphemeralRole | undefined;
  let databaseName: string | undefined;
  let repository: RlsPrismaPartyRepository;

  const actor = (tenantId: string, personal = true): PartyActor => ({
    tenantId, userId: randomUUID(), roles: ["manager"],
    permissions: personal ? ["parties:read", "parties:read_personal"] : ["parties:read"],
  } as PartyActor);

  async function tenant(): Promise<string> {
    const slug = `leg-m08-05p-${randomUUID().replaceAll("-", "").slice(0, 10)}`;
    const rows = await db.$queryRawUnsafe(`INSERT INTO tenants(name,slug) VALUES($1,$1) RETURNING id::text`, slug) as Array<{ id: string }>;
    return rows[0]!.id;
  }

  async function party(tenantId: string, who: PartyActor, name: string) {
    return repository.create({
      tenantId, kind: "PERSON", displayName: name, tradeName: `${name} Comercial`, documentType: "NONE",
      identityConfidence: "PROVISIONAL", isActive: true, notes: "preservar",
      documents: [{ type: "RG", value: randomUUID(), source: "operator" }],
      contacts: [
        { kind: "ADDRESS", source: "operator", street: "Rua Antiga", number: "10", city: "São Paulo", state: "SP", postalCode: "01002000" },
        { kind: "PHONE", source: "operator", phone: "11999990000" },
        { kind: "EMAIL", source: "operator", email: "pessoa@example.invalid" },
      ], kinds: ["OWNER"], createdBy: who.userId, updatedBy: who.userId,
    });
  }

  before(async () => {
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_leg_m08_05p_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString!); target.pathname = `/${databaseName}`;
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe", timeout: 900_000 });
    db = createPrismaClient(target.toString());
    role = await createEphemeralRole(db, target.toString(), (connection) => {
      const url = new URL(connection);
      const options = url.searchParams.get("options");
      // Exercita o recibo mesmo quando o padrão da sessão seria um snapshot fixo.
      url.searchParams.set("options", [options, "-c default_transaction_isolation=serializable"].filter(Boolean).join(" "));
      return createPrismaClient(url.toString());
    });
    repository = new RlsPrismaPartyRepository(role.client);
  });

  after(async () => {
    await role?.drop();
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("T-AD1: correção Prisma versiona endereço e preserva cadastro e outros contatos", async () => {
    const tenantId = await tenant(); const who = actor(tenantId); const seeded = await party(tenantId, who, "Pessoa AD1");
    const before = await repository.findById(tenantId, seeded.id);
    const result = await new PartyAddressService(repository).update(who, seeded.id, ADDRESS);
    assert.equal(result.unchanged, false);
    const after = (await repository.findById(tenantId, seeded.id))!;
    const oldAddress = after.contacts.find((contact) => contact.street === "Rua Antiga")!;
    const newAddress = after.contacts.find((contact) => contact.id === result.contactId)!;
    assert.equal(oldAddress.isCurrent, false); assert.ok(oldAddress.validTo); assert.equal(oldAddress.number, "10");
    assert.equal(newAddress.isCurrent, true);
    assert.equal(after.displayName, before!.displayName); assert.deepEqual(after.documents, before!.documents);
    assert.deepEqual(after.contacts.filter((contact) => contact.kind !== "ADDRESS").map((contact) => [contact.kind, contact.phone, contact.email]), before!.contacts.filter((contact) => contact.kind !== "ADDRESS").map((contact) => [contact.kind, contact.phone, contact.email]));
    const rows = await db.$queryRawUnsafe(`SELECT created_by::text FROM party_contacts WHERE tenant_id=$1::uuid AND id=$2::uuid`, tenantId, result.contactId) as Array<{ created_by: string }>;
    assert.equal(rows[0]?.created_by, who.userId);
  });

  test("T-AD2: outra organização recebe 404 sem alterar; a própria consegue corrigir", async () => {
    const tenantA = await tenant(); const tenantB = await tenant(); const actorA = actor(tenantA); const actorB = actor(tenantB);
    const target = await party(tenantB, actorB, "Pessoa B");
    await assert.rejects(new PartyAddressService(repository).update(actorA, target.id, ADDRESS), (error: unknown) => error instanceof PartyError && error.statusCode === 404);
    assert.equal((await repository.findById(tenantB, target.id))!.contacts.some((contact) => contact.street === "Rua Nova"), false);
    assert.equal((await new PartyAddressService(repository).update(actorB, target.id, ADDRESS)).unchanged, false);
    assert.equal((await repository.findById(tenantB, target.id))!.contacts.some((contact) => contact.street === "Rua Nova" && contact.isCurrent), true);
  });

  test("T-AD2b: serviço Prisma não tenta update fora da organização", async () => {
    const tenantA = await tenant(); const tenantB = await tenant(); const actorA = actor(tenantA); const actorB = actor(tenantB);
    const target = await party(tenantB, actorB, "Pessoa B contador");
    let updates = 0;
    const counted = new Proxy(repository, {
      get(object, property) {
        if (property === "update") return (...args: Parameters<PartyRepository["update"]>) => { updates += 1; return object.update(...args); };
        const value = Reflect.get(object, property) as unknown;
        return typeof value === "function" ? value.bind(object) : value;
      },
    }) as PartyRepository;
    await assert.rejects(new PartyAddressService(counted).update(actorA, target.id, ADDRESS), (error: unknown) => error instanceof PartyError && error.statusCode === 404);
    assert.equal(updates, 0);
    assert.equal((await repository.findById(tenantB, target.id))!.contacts.some((contact) => contact.street === "Rua Nova"), false);
  });

  test("T-FPARTES-R5/R6-DB: a escrita e o registro de acesso confirmam na mesma transação", async () => {
    const tenantId = await tenant();
    const manager = actor(tenantId);
    const seeded = await party(tenantId, manager, "Cadastro antes da falha");
    assert.ok(role);
    const unavailableAudit = role.client.$extends({
      query: {
        partyDataAccessLog: {
          create: ({ args, query }) => query({ ...args, data: { ...args.data, purpose: "" } }),
        },
      },
    });
    const serviceWithFailure = new PartyService(new RlsPrismaPartyRepository(unavailableAudit as unknown as PrismaClient));
    const service = new PartyService(repository);
    const body = {
      kind: "PERSON", display_name: "Cadastro novo", document_type: "NONE", document_absence_reason: "Não apresentado",
      contacts: [{ kind: "PHONE", phone: "11999990000", source: "operator" }],
    };
    const patch = { display_name: "Cadastro alterado" };

    const auditConstraint = (error: unknown) =>
      error instanceof PartyAccessLogError && /party_data_access_logs_required_chk/.test(String(error.cause));
    await assert.rejects(serviceWithFailure.create(manager, body, "party_create"), auditConstraint);
    await assert.rejects(serviceWithFailure.update(manager, seeded.id, patch, true), auditConstraint);
    assert.deepEqual((await repository.list({ tenantId })).map(({ displayName }) => displayName), ["Cadastro antes da falha"]);

    const created = await service.create(manager, body, "party_create");
    await service.update(manager, seeded.id, patch, true);
    const rows = await db.$queryRawUnsafe(
      `SELECT actor_id::text, party_id::text, purpose FROM party_data_access_logs WHERE tenant_id = $1::uuid ORDER BY purpose`,
      tenantId,
    );
    assert.deepEqual(rows, [
      { actor_id: manager.userId, party_id: created.id, purpose: "party_create" },
      { actor_id: manager.userId, party_id: seeded.id, purpose: "party_update" },
    ]);
  });

  test("T-FPARTESB-R5-R6-RECIBO-DB: reenvios concorrentes compartilham o resultado e a trilha", async () => {
    const tenantId = await tenant();
    assert.ok(role);
    const userId = randomUUID();
    await db.$executeRawUnsafe(
      "INSERT INTO users(id, tenant_id, name, email, status) VALUES ($1::uuid,$2::uuid,$3,$4,'ACTIVE')",
      userId, tenantId, "Pessoa responsável", userId + "@example.invalid",
    );
    const manager = { ...actor(tenantId), userId };
    const service = buildPrismaPartyService(role.client);
    const body = {
      kind: "PERSON", display_name: "Pessoa com recibo", document_type: "NONE",
      document_absence_reason: "Não apresentado", client_action_id: randomUUID(),
      contacts: [{ kind: "PHONE", phone: "11999990000", source: "operator" }],
    };
    const create = () => service.writeResponse(manager, "party:create", body, async (scoped, payload) => {
      const party = await scoped.create(manager, payload, "party_create");
      return (personal) => toPartyDto(party, personal);
    });

    const [created, repeatedCreate] = await Promise.all([create(), create()]);
    assert.deepEqual(repeatedCreate, created);
    const patch = { display_name: "Nome corrigido", client_action_id: randomUUID() };
    const update = (input: typeof patch) => service.writeResponse(manager, "party:update:" + created.id, input, async (scoped, payload) => {
      const party = await scoped.update(manager, created.id, payload, true);
      return (personal) => toPartyDto(party, personal);
    });
    const [updated, repeatedUpdate] = await Promise.all([update(patch), update(patch)]);
    assert.equal(updated.displayName, "Nome corrigido");
    assert.deepEqual(repeatedUpdate, updated);
    await assert.rejects(update({ ...patch, display_name: "Conteúdo diferente" }), { statusCode: 409 });
    assert.deepEqual(await create(), created, "o recibo de criação conserva o retrato original");
    assert.equal((await repository.list({ tenantId })).length, 1);

    const logs = await db.$queryRawUnsafe(
      "SELECT purpose FROM party_data_access_logs WHERE tenant_id = $1::uuid ORDER BY purpose",
      tenantId,
    );
    assert.deepEqual(logs, [{ purpose: "party_create" }, { purpose: "party_update" }]);
  });

  test("T-FPARTESBB-MASCARA-DB: recibos guardam a versão totalmente mascarada e preservam a resposta autorizada", async () => {
    const tenantId = await tenant();
    assert.ok(role);
    const userId = randomUUID();
    await db.$executeRawUnsafe(
      "INSERT INTO users(id, tenant_id, name, email, status) VALUES ($1::uuid,$2::uuid,$3,$4,'ACTIVE')",
      userId, tenantId, "Pessoa responsável", userId + "@example.invalid",
    );
    const manager = { ...actor(tenantId), userId };
    const maskedActor = { ...actor(tenantId, false), userId };
    const service = buildPrismaPartyService(role.client);
    const body = {
      kind: "PERSON", display_name: "Pessoa com documento curto", document_type: "FOREIGN", document: "72",
      documents: [{ type: "RG", value: "8", source: "operator" }],
      contacts: [{ kind: "PHONE", phone: "239", source: "operator" }], client_action_id: randomUUID(),
    };
    const create = (who: PartyActor) => service.writeResponse(who, "party:create", body, async (scoped, payload) => {
      const party = await scoped.create(who, payload, "party_create");
      return (personal) => toPartyDto(party, personal);
    });
    const personal = await create(manager);
    const masked = await create(maskedActor);
    assert.equal(personal.document, "72");
    assert.equal(masked.document, "**");
    assert.equal(masked.documents[0]?.value, "*");
    assert.equal(masked.contacts[0]?.phone, "***");
    assert.deepEqual(await create(manager), personal);
    assert.deepEqual(await create(maskedActor), masked);
    const stored = await db.$queryRawUnsafe(
      "SELECT response FROM party_write_receipts WHERE tenant_id = $1::uuid AND actor_user_id = $2::uuid AND client_action_id = $3",
      tenantId, userId, body.client_action_id,
    );
    assert.deepEqual(stored, [{ response: { maskVersion: 2, masked, personal } }]);
  });

  test("T-AD3: leitura pessoal Prisma registra antes de devolver; leitura mascarável não registra", async () => {
    const tenantId = await tenant(); const manager = actor(tenantId); const seeded = await party(tenantId, manager, "Pessoa AD3");
    const service = await withPersonalReadLog(async () => new PartyService(repository))();
    assert.equal((await service.get(manager, seeded.id)).displayName, "Pessoa AD3");
    let rows = await db.$queryRawUnsafe(`SELECT actor_id::text,field_class,purpose FROM party_data_access_logs WHERE tenant_id=$1::uuid AND party_id=$2::uuid`, tenantId, seeded.id) as Array<{ actor_id: string; field_class: string; purpose: string }>;
    assert.deepEqual(rows, [{ actor_id: manager.userId, field_class: "PERSONAL_DATA", purpose: "party_detail" }]);
    await service.get(actor(tenantId, false), seeded.id);
    rows = await db.$queryRawUnsafe(`SELECT actor_id::text,field_class,purpose FROM party_data_access_logs WHERE tenant_id=$1::uuid AND party_id=$2::uuid`, tenantId, seeded.id);
    assert.equal(rows.length, 1);
  });
}

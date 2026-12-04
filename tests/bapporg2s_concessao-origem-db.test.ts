import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { after } from "node:test";

import pg from "pg";

import { captureSettled } from "./helpers/pg-barrier.js";
import { administradorDe, papelGlobal } from "./helpers/users-seg-desativado-sessao.js";
import { call, desmontarArnes, login, montarArnes, novaFamilia, type Arnes } from "./bapporg2s_familia-helper.js";

// SONDA do planejador (plan-18313-fable): a ORIGEM da concessão é o par onde o login NASCEU (o vínculo que não é
// concessão nem religação), em qualquer ordem de uuid e em corrida. R2S2A-01 e R2S2A-02.
const connectionString = process.env.DATABASE_URL!;
process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
process.env.JWT_EXPIRES_IN = "15m";

let harnessPromise: Promise<Arnes> | undefined;
const harness = (): Promise<Arnes> => (harnessPromise ??= montarArnes(connectionString));

after(async () => {
  const h = harnessPromise ? await harnessPromise.catch(() => undefined) : undefined;
  if (h) {
    await h.admin.userCreationLog.deleteMany({ where: { tenant_id: { in: h.tenantIds } } }).catch(() => undefined);
    await desmontarArnes(h);
  }
});

const hex = (n: number) => randomBytes(n).toString("hex");
const idMenor = () => `00000000-0000-4000-8000-${hex(6)}`;
const idMaior = () => `ffffffff-ffff-4fff-8fff-${hex(6)}`;

async function patioNoGrupo(h: Arnes, groupId: string, id: string): Promise<string> {
  const tenant = await h.admin.tenant.create({ data: { id, name: `S2P origem ${id.slice(-12)}`, slug: `s2p-o-${id.slice(-12)}-${hex(3)}` } });
  h.tenantIds.push(tenant.id);
  await papelGlobal(h, "field_technician", "tenant");
  await h.admin.economicGroupMember.create({
    data: { tenant_id: tenant.id, group_id: groupId, valid_from: new Date("2026-01-01T00:00:00Z"), valid_to: null },
  });
  return tenant.id;
}

async function conceder(h: Arnes, tenantId: string, email: string) {
  const admin = await administradorDe(h, tenantId);
  return call(h, "/api/v1/users/access-grants", { method: "POST", headers: admin.headers, body: { email, name: "Técnico do grupo" } });
}

async function origemGravada(h: Arnes, tenantId: string): Promise<string | null> {
  const row = await h.admin.userCreationLog.findFirst({ where: { tenant_id: tenantId, state: "concessao" }, orderBy: { seq: "desc" }, select: { origin_tenant_id: true } });
  return row?.origin_tenant_id ?? null;
}

// B-LEG-M12-03V (Emenda 4, GO3; o mesmo defeito em GK11-DET) — a DONA da trava vive no servidor e solta no servidor.
//
// O `ate(h, 1, 1_200)` antigo contava QUALQUER sessão do papel em Lock durante 1,2 s contados do envio HTTP: numa máquina
// lenta, ou sob carga no CI, a concessão chegava à trava depois de a janela fechar e o teste culpava o produto com w=0
// (2 de 2 vermelhos no arquivo intacto; CI de #676, #693, #697, #708). E o outro lado também era relógio: a concessão
// roda sob `USER_CREATION_BUDGET` (lock_timeout de 2 s; estourar vira 503 `creation_unavailable`, K14), e a soltura
// passava pelo Node (sondagem + pool + COMMIT) — sob CPU cheia, "parou → soltou" passou de 2 s e veio 503 (medido).
//
// Agora a dona é UMA conexão própria que manda, numa só mensagem ao servidor: BEGIN; trava; sinal; laço; COMMIT.
//   · sinal: depois de travar, a dona troca o próprio `application_name` (o teste só dispara a concessão quando o vê);
//   · laço (no Postgres): sai quando uma sessão do PAPEL do arnês tem `pg_blocking_pids` ⊇ {pid da dona} com trava de
//     LINHA não concedida (transactionid/tuple — nunca relation: DDL alheio na tabela não conta), e avisa (NOTICE) quem
//     parou, com que trava e em que statement;
//   · o COMMIT vem na mesma mensagem, logo depois do laço: entre a concessão parar e a trava cair não há Node, pool nem
//     relógio de teste — só o próprio servidor.
// "Concluiu sem esperar" = a concessão liquidou com a transação da dona ainda aberta (lido no banco): o defeito de
// produto, que reprova pela asserção do caso. O prazo do laço (20 s) só converte coreografia travada em erro com nome;
// ele nunca decide o desfecho.
const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;

type Espera =
  | { readonly status: "parada"; readonly aviso: string }
  | { readonly status: "concluiu-sem-esperar" };

async function donaNoServidor(h: Arnes, rotulo: string, travarSql: string) {
  const cliente = new pg.Client({ connectionString });
  const avisos: string[] = [];
  cliente.on("notice", (aviso) => avisos.push(String(aviso.message)));
  await cliente.connect();
  const pid = Number((await cliente.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid);
  const sinal = `go-dona-travada-${pid}`;
  const roteiro = `
    BEGIN;
    ${travarSql};
    SELECT set_config('application_name', ${literal(sinal)}, false);
    DO $dona$
    DECLARE
      dona int := pg_backend_pid();
      prazo timestamptz := clock_timestamp() + interval '20 seconds';
      achado record;
    BEGIN
      LOOP
        PERFORM pg_stat_clear_snapshot();
        SELECT a.pid, left(regexp_replace(a.query, '[[:space:]]+', ' ', 'g'), 90) AS query,
               (SELECT string_agg(l.locktype, '/' ORDER BY l.locktype) FROM pg_locks l WHERE l.pid = a.pid AND NOT l.granted) AS travas
          INTO achado
          FROM pg_stat_activity a
         WHERE a.usename = ${literal(h.role.roleName)}
           AND dona = ANY(pg_blocking_pids(a.pid))
           AND EXISTS (SELECT 1 FROM pg_locks l WHERE l.pid = a.pid AND NOT l.granted AND l.locktype IN ('transactionid', 'tuple'))
         LIMIT 1;
        IF FOUND THEN
          RAISE NOTICE 'parada: pid % · trava % · %', achado.pid, achado.travas, achado.query;
          EXIT;
        END IF;
        IF clock_timestamp() > prazo THEN
          RAISE EXCEPTION 'coreografia: % — ninguém do papel parou atrás do pid %', ${literal(rotulo)}, dona;
        END IF;
        PERFORM pg_sleep(0.005);
      END LOOP;
    END
    $dona$;
    COMMIT;
  `;
  const fim = captureSettled(cliente.query(roteiro));

  for (;;) {
    const visto = await h.admin.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid = ${pid}::int AND application_name = ${sinal}`;
    if (visto[0]!.n > 0) break;
    const cedo = await Promise.race([fim, Promise.resolve(undefined)]);
    if (cedo !== undefined) assert.fail(`coreografia: ${rotulo} — a dona terminou antes de travar: ${JSON.stringify(cedo)}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  return {
    /** Espera a dona soltar (parada vista no servidor) OU a concessão liquidar com a dona ainda aberta. */
    async esperar(concessao: Promise<unknown>): Promise<Espera> {
      const primeiro = await Promise.race([fim.then(() => "dona" as const), concessao.then(() => "concessao" as const, () => "concessao" as const)]);
      if (primeiro === "concessao") {
        const aberta = await h.admin.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid = ${pid}::int AND backend_xid IS NOT NULL`;
        if (aberta[0]!.n > 0) {
          // A concessão liquidou com a dona ainda aberta. Se a dona já avisou a parada, a concessão esperou e desistiu
          // (o orçamento de trava do produto); sem aviso, ela passou sem esperar X.
          await h.admin.$queryRaw`SELECT pg_cancel_backend(${pid}::int)`;
          await fim;
          const avisada = avisos.find((texto) => texto.startsWith("parada:"));
          return avisada ? { status: "parada", aviso: avisada } : { status: "concluiu-sem-esperar" };
        }
      }
      const desfecho = await fim;
      if (desfecho.status === "rejected") throw desfecho.reason;
      const aviso = avisos.find((texto) => texto.startsWith("parada:"));
      assert.ok(aviso, `coreografia: ${rotulo} — a dona soltou sem aviso de parada (avisos: ${JSON.stringify(avisos)})`);
      return { status: "parada", aviso };
    },
    async fechar(): Promise<void> {
      await cliente.end();
    },
  };
}

for (const [nome, novoId] of [["Y de id MENOR que X", idMenor], ["Y de id MAIOR que X", idMaior]] as const) {
  test(`GO1 (${nome}) — concessão a Y e depois a Z: a origem gravada de Z é X, onde o login nasceu`, async () => {
    const h = await harness();
    const f = await novaFamilia(h, "go1", { pairs: 1 });
    const x = f.orgs[0]!;
    const y = await patioNoGrupo(h, f.groupId, novoId());
    const z = await patioNoGrupo(h, f.groupId, idMaior());

    assert.equal((await conceder(h, y, f.email)).status, 201);
    assert.equal((await conceder(h, z, f.email)).status, 201);
    const oy = await origemGravada(h, y);
    const oz = await origemGravada(h, z);
    console.log(`# SONDA GO1 ${nome}: origem(Y)=${oy === x.tenantId ? "X" : "outro"} origem(Z)=${oz === x.tenantId ? "X" : oz === y ? "Y" : "outro"}`);
    assert.equal(oy, x.tenantId, "GO1: a origem de Y é X");
    assert.equal(oz, x.tenantId, "GO1: a origem de Z é X, não o pátio que recebeu a 1ª concessão");
  });
}

test("GO2 — concessão a Y e a Z ao mesmo tempo (os dois de id menor que X), 10 rodadas: as duas 201 e as duas origens são X", { timeout: 300_000 }, async () => {
  const h = await harness();
  let erradas = 0;

  for (let round = 0; round < 10; round += 1) {
    const f = await novaFamilia(h, `go2-${round}`, { pairs: 1 });
    const x = f.orgs[0]!;
    const y = await patioNoGrupo(h, f.groupId, idMenor());
    const z = await patioNoGrupo(h, f.groupId, idMenor());
    const adminY = await administradorDe(h, y);
    const adminZ = await administradorDe(h, z);
    const grant = (admin: typeof adminY) => call(h, "/api/v1/users/access-grants", { method: "POST", headers: admin.headers, body: { email: f.email, name: "Técnico do grupo" } });
    const [a, b] = await Promise.all([grant(adminY), grant(adminZ)]);

    assert.deepEqual([a.status, b.status], [201, 201], `GO2 rodada ${round}`);
    if ((await origemGravada(h, y)) !== x.tenantId || (await origemGravada(h, z)) !== x.tenantId) erradas += 1;
  }

  console.log(`# SONDA GO2: rodadas com origem errada = ${erradas} de 10`);
  assert.equal(erradas, 0, "GO2: toda concessão grava X como origem");
});

test("GO3 — com Y (id menor) já concedido e a credencial de X travada por uma troca em voo, a concessão a Z ESPERA X", { timeout: 60_000 }, async () => {
  const h = await harness();
  const f = await novaFamilia(h, "go3", { pairs: 1 });
  const x = f.orgs[0]!;
  const y = await patioNoGrupo(h, f.groupId, idMenor());
  const z = await patioNoGrupo(h, f.groupId, idMaior());

  assert.equal((await conceder(h, y, f.email)).status, 201);
  const adminZ = await administradorDe(h, z);
  const dona = await donaNoServidor(
    h,
    "GO3, a concessão atrás da credencial de X",
    `SELECT id FROM local_auth_credentials WHERE tenant_id = ${literal(x.tenantId)}::uuid AND user_id = ${literal(x.userId)}::uuid FOR UPDATE`,
  );
  let espera: Espera;
  let g: Awaited<ReturnType<typeof call>> | undefined;
  try {
    const grant = captureSettled(call(h, "/api/v1/users/access-grants", { method: "POST", headers: adminZ.headers, body: { email: f.email, name: "Técnico do grupo" } }));
    espera = await dona.esperar(grant);
    const resposta = await grant;
    g = resposta.status === "fulfilled" ? resposta.value : undefined;
  } finally {
    await dona.fechar();
  }
  console.log(`# SONDA GO3: ${espera.status === "parada" ? espera.aviso : "concluiu sem esperar X"} · concessão ${g?.status ?? "rejeitada"} ${g?.body.error?.reason ?? ""}`);
  assert.equal(espera.status, "parada", "GO3: a concessão espera a credencial de X");
  assert.equal(g?.status, 201, "GO3: X solto, a concessão responde 201");
  assert.equal(await origemGravada(h, z), x.tenantId, "GO3: e a origem gravada de Z é X");
});

test("GO4 — par legado sem vínculo, de id menor, com outra senha: a concessão copia do par da IDENTIDADE, nunca do legado", async () => {
  const h = await harness();
  const f = await novaFamilia(h, "go4", { pairs: 1, password: "SenhaDoLogin!B-123" });
  const v = f.orgs[0]!;
  const { hashPassword } = await import("../src/modules/auth/services/password.service.js");
  const legado = await patioNoGrupo(h, f.groupId, idMenor());
  const user = await h.admin.user.create({ data: { tenant_id: legado, name: "Legado", email: f.email, status: "active" } });
  const outra = await hashPassword("SenhaDoLegado!A-123");

  await h.admin.localAuthCredential.create({ data: { tenant_id: legado, user_id: user.id, email: f.email, password_hash: outra.password_hash, password_algorithm: outra.password_algorithm } });
  const y = await patioNoGrupo(h, f.groupId, idMaior());
  const g = await conceder(h, y, f.email);

  assert.equal(g.status, 201, `GO4: concessão ${g.status} ${JSON.stringify(g.body).slice(0, 160)}`);
  const credY = await h.admin.localAuthCredential.findFirst({ where: { tenant_id: y, email: f.email }, select: { password_hash: true } });
  const credV = await h.admin.localAuthCredential.findFirst({ where: { tenant_id: v.tenantId, email: f.email }, select: { password_hash: true } });
  const oy = await origemGravada(h, y);
  console.log(`# SONDA GO4: hash de Y = ${credY?.password_hash === credV?.password_hash ? "do login" : credY?.password_hash === outra.password_hash ? "do LEGADO" : "outro"} · origem = ${oy === v.tenantId ? "V" : "outro"}`);
  assert.equal(credY?.password_hash, credV?.password_hash, "GO4: Y recebe a senha do login da identidade");
  assert.equal(oy, v.tenantId, "GO4: a origem é o par da identidade");
  assert.equal((await login(h, y, f.email, "SenhaDoLogin!B-123")).status, 200, "GO4: a senha do login entra em Y");
});

test("GO5 — sem par de origem no grupo, 404; com dois pares de origem da mesma identidade, 409; nada é criado", async () => {
  const h = await harness();
  const f = await novaFamilia(h, "go5a", { pairs: 2 });
  await h.admin.economicGroupMember.deleteMany({ where: { tenant_id: f.orgs[0]!.tenantId } });
  const z = await patioNoGrupo(h, f.groupId, idMaior());
  const a = await conceder(h, z, f.email);
  const g = await novaFamilia(h, "go5b", { pairs: 2 });
  await h.admin.$executeRaw`UPDATE auth_identity_links SET attached_via = 'backfill' WHERE identity_id = ${g.identityId}::uuid`;
  const w = await patioNoGrupo(h, g.groupId, idMaior());
  const b = await conceder(h, w, g.email);

  console.log(`# SONDA GO5: sem origem ${a.status} ${a.body.error?.reason} · duas origens ${b.status} ${b.body.error?.reason}`);
  assert.equal(a.status, 404, "GO5: sem par de origem no grupo, 404");
  assert.equal(b.status, 409, "GO5: duas origens, 409");
  assert.equal(await h.admin.user.count({ where: { tenant_id: { in: [z, w] }, email: { in: [f.email, g.email] } } }), 0, "GO5: nada criado");
});

test("GK11-DET — criação do login em voo em X (a linha em_curso aberta) e concessão em Y: a concessão espera e dá 201", { timeout: 60_000 }, async () => {
  const h = await harness();
  const base = await novaFamilia(h, "gk11", { pairs: 1 });
  const x = base.orgs[0]!;
  const y = await patioNoGrupo(h, base.groupId, idMaior());
  const adminY = await administradorDe(h, y);
  const email = `s2p-gk11-${hex(4)}@example.com`;
  const { creationEmailKey } = await import("../src/modules/core-saas/services/user-creation-log.js");
  const { hashPassword } = await import("../src/modules/auth/services/password.service.js");
  const senha = await hashPassword("SenhaNovoLogin!123");
  // A criação em voo, a mesma de antes (linha em_curso, login, identidade, vínculo, credencial, confirmado), agora no
  // servidor e sem COMMIT até a concessão parar atrás dela.
  const dona = await donaNoServidor(h, "GK11-DET, a concessão atrás da criação em voo", `
    DO $criacao$
    DECLARE
      v_seq bigint;
      v_user uuid;
      v_identidade uuid := gen_random_uuid();
    BEGIN
      INSERT INTO user_creation_log (tenant_id, email_key, state) VALUES (${literal(x.tenantId)}::uuid, ${literal(creationEmailKey(email))}, 'em_curso') RETURNING seq INTO v_seq;
      INSERT INTO users (tenant_id, name, email, status) VALUES (${literal(x.tenantId)}::uuid, 'Novo login', ${literal(email)}, 'active') RETURNING id INTO v_user;
      INSERT INTO auth_identities (id, created_at) VALUES (v_identidade, now());
      INSERT INTO auth_identity_links (identity_id, tenant_id, user_id, attached_via) VALUES (v_identidade, ${literal(x.tenantId)}::uuid, v_user, 'backfill');
      INSERT INTO local_auth_credentials (tenant_id, user_id, email, password_hash, password_algorithm) VALUES (${literal(x.tenantId)}::uuid, v_user, ${literal(email)}, ${literal(senha.password_hash)}, ${literal(senha.password_algorithm)});
      UPDATE user_creation_log SET state = 'confirmado', user_id = v_user WHERE seq = v_seq;
    END
    $criacao$`);
  let espera: Espera;
  let g: Awaited<ReturnType<typeof call>> | undefined;
  try {
    const grant = captureSettled(call(h, "/api/v1/users/access-grants", { method: "POST", headers: adminY.headers, body: { email, name: "Técnico do grupo" } }));
    espera = await dona.esperar(grant);
    const resposta = await grant;
    g = resposta.status === "fulfilled" ? resposta.value : undefined;
  } finally {
    await dona.fechar();
  }
  console.log(`# SONDA GK11-DET: ${espera.status === "parada" ? espera.aviso : "concluiu sem esperar a criação"} · concessão ${g?.status ?? "rejeitada"} ${g?.body.error?.reason ?? ""}`);
  assert.equal(espera.status, "parada", "GK11-DET: a concessão espera a criação em voo");
  assert.equal(g?.status, 201, "GK11-DET: e, ao passar, enxerga o login criado");
});

test("GO6 — par de RELIGAÇÃO da mesma identidade no grupo, de id menor e com o mesmo e-mail: a origem continua sendo X", async () => {
  const h = await harness();
  const f = await novaFamilia(h, "go6", { pairs: 1 });
  const x = f.orgs[0]!;
  const { hashPassword } = await import("../src/modules/auth/services/password.service.js");
  const w = await patioNoGrupo(h, f.groupId, idMenor());
  const user = await h.admin.user.create({ data: { tenant_id: w, name: "Conta religada", email: f.email, status: "active" } });
  const outra = await hashPassword("SenhaDaReligada!A-123");

  await h.admin.localAuthCredential.create({ data: { tenant_id: w, user_id: user.id, email: f.email, password_hash: outra.password_hash, password_algorithm: outra.password_algorithm } });
  await h.admin.$executeRaw`INSERT INTO auth_identity_links (identity_id, tenant_id, user_id, attached_via) VALUES (${f.identityId}::uuid, ${w}::uuid, ${user.id}::uuid, 'religacao')`;
  const z = await patioNoGrupo(h, f.groupId, idMaior());
  const g = await conceder(h, z, f.email);
  const oz = await origemGravada(h, z);
  const credZ = await h.admin.localAuthCredential.findFirst({ where: { tenant_id: z, email: f.email }, select: { password_hash: true } });

  console.log(`# SONDA GO6: concessão ${g.status} ${g.body.error?.reason ?? ""} · origem = ${oz === x.tenantId ? "X" : oz === w ? "RELIGADA" : "nenhuma"} · hash = ${credZ?.password_hash === outra.password_hash ? "da RELIGADA" : "do login"}`);
  assert.equal(g.status, 201, "GO6: a concessão passa");
  assert.equal(oz, x.tenantId, "GO6: a origem é X, não a conta religada");
  assert.notEqual(credZ?.password_hash, outra.password_hash, "GO6: Z não recebe a senha da conta religada");
});

// B-APP-ORG-2S (Emenda 1.8.3.17, Adendo 1, I4; C1-05; `D-DONO-2111-1813-LEITURAS`, item 2): o vínculo de origem
// `desvinculo` continua sendo origem (ele não é concessão nem religação). Mutação MO-DESV.
test("GO7 — o vínculo de X é `desvinculo`: a concessão a Y dá 201 e a origem gravada de Y é X", async () => {
  const h = await harness();
  const f = await novaFamilia(h, "go7", { pairs: 1 });
  const x = f.orgs[0]!;
  await h.admin.$executeRaw`UPDATE auth_identity_links SET attached_via = 'desvinculo' WHERE tenant_id = ${x.tenantId}::uuid AND user_id = ${x.userId}::uuid`;
  const y = await patioNoGrupo(h, f.groupId, idMenor());
  const g = await conceder(h, y, f.email);
  const oy = await origemGravada(h, y);

  console.log(`# SONDA GO7: concessão ${g.status} ${g.body.error?.reason ?? ""} · origem = ${oy === x.tenantId ? "X" : "outra"}`);
  assert.equal(g.status, 201, "GO7: a concessão passa");
  assert.equal(oy, x.tenantId, "GO7: a origem gravada é X, o vínculo `desvinculo`");
});

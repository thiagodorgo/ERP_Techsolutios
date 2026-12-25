import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import { snapshotRoleLockWaiters, type RoleLockWaitSnapshot } from "./helpers/pg-barrier.js";
import {
  travarConcessaoAposOrigem,
  travarPrimeiraEscritaDoEmail,
  travarReligacaoAposMover,
  type Barreira,
} from "./helpers/senha-corrida-barreiras.js";
import { administradorDe, papelGlobal } from "./helpers/users-seg-desativado-sessao.js";
import { call, desmontarArnes, montarArnes, novaFamilia, type Arnes, type Familia } from "./bapporg2s_familia-helper.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M08-07 · VOLTA do PR #712 (estudo-falha-pr712-1, A7/A8: GR6 e K1 com 503 no push 47223599526).
//
// A propriedade: a barreira que uma corrida de senha monta para a SUA família não segura a criação nem a
// concessão de OUTRA família. As suítes `-db` rodam em paralelo no mesmo banco; uma barreira global (a linha
// de sistema de `roles`, uma tabela inteira) para a suíte vizinha até o orçamento de trava do produto (2 s)
// estourar, e a vizinha recebe 503 `creation_unavailable`.
//
// Sem relógio de coreografia: cada barreira é montada EXATAMENTE como `bapporg2s_senha-corrida-db.test.ts` a
// monta (a fonte é a mesma, `helpers/senha-corrida-barreiras.ts`), o controle positivo prova que ela segura a
// concessão da própria família (sessão do papel bloqueada pelo pid da barreira, visto em pg_locks antes de a
// concessão responder), e só então dispara a vizinha.
// A barreira só é solta depois que a vizinha RESPONDEU ou foi VISTA bloqueada pela barreira (ou pelo pedido que
// a barreira segura) em `pg_locks`/`pg_stat_activity`. Visto bloqueado = vermelho, com o retrato.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

test("a corrida de senha não monta barreira de recurso global (nem `LOCK TABLE`, nem a linha de sistema de `roles`)", () => {
  const fonte = readFileSync(new URL("./bapporg2s_senha-corrida-db.test.ts", import.meta.url), "utf8");

  assert.doesNotMatch(fonte, /LOCK\s+TABLE/i, "a corrida de senha trava uma TABELA inteira: segura toda suíte ao lado");
  assert.doesNotMatch(fonte, /FROM\s+roles\b/i, "a corrida de senha trava a linha de sistema de `roles`: segura toda criação ao lado");
});

if (!connectionString) {
  test("B-LEG-M08-07 · barreira isolada exige DATABASE_URL e um PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e rode as migrações para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  let harnessPromise: Promise<Arnes> | undefined;
  const harness = (): Promise<Arnes> => (harnessPromise ??= montarArnes(connectionString));

  after(async () => {
    const h = harnessPromise ? await harnessPromise.catch(() => undefined) : undefined;
    if (h) await desmontarArnes(h);
  });

  type Resposta = Awaited<ReturnType<typeof call>>;
  type Desfecho = { readonly desfecho: "respondeu" } | { readonly desfecho: "bloqueado"; readonly retrato: RoleLockWaitSnapshot };

  async function patioNoGrupo(h: Arnes, f: Familia, tag: string): Promise<string> {
    const suffix = `${tag}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const tenant = await h.admin.tenant.create({ data: { name: `S2P isolada ${suffix}`, slug: `s2p-iso-${suffix}` } });
    h.tenantIds.push(tenant.id);
    await papelGlobal(h, "field_technician", "tenant");
    await h.admin.economicGroupMember.create({
      data: { tenant_id: tenant.id, group_id: f.groupId, valid_from: new Date("2026-01-01T00:00:00Z"), valid_to: null },
    });
    return tenant.id;
  }

  // Espera por EVENTO, sem prazo próprio (o teto é o timeout do teste): ou o pedido respondeu, ou uma sessão do
  // papel (fora de `ignorar`) está bloqueada por um dos `bloqueadores` em pg_locks. Os dois acontecem sempre: o
  // pedido bloqueado responde quando o prazo de trava do PRODUTO estoura. Nenhum relógio do teste decide nada.
  async function bloqueadoOuRespondeu(
    h: Arnes,
    pendente: Promise<unknown>,
    bloqueadores: readonly number[],
    ignorar: readonly number[] = [],
  ): Promise<Desfecho> {
    let resolvido = false;
    void pendente.then(() => { resolvido = true; }, () => { resolvido = true; });
    for (;;) {
      if (resolvido) return { desfecho: "respondeu" };
      const retratos = await snapshotRoleLockWaiters(h.admin, h.role.roleName);
      const preso = retratos.find((row) => !ignorar.includes(row.pid) && row.blockedBy.some((pid) => bloqueadores.includes(pid)));
      if (preso) return { desfecho: "bloqueado", retrato: preso };
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
  }

  const casos: ReadonlyArray<{
    readonly nome: string;
    readonly montar: (h: Arnes, a: Familia, zA: string) => Promise<Barreira>;
  }> = [
    { nome: "concessão parada depois de ler a origem (GR6-DET, G9b-DET, GP-ATOM-TARDIA)", montar: (h, a) => travarConcessaoAposOrigem(h, a.identityId) },
    { nome: "concessão parada na primeira escrita (GP-ATOM-TARDIA+)", montar: (h, a, zA) => travarPrimeiraEscritaDoEmail(h, zA, a.email) },
    { nome: "religação parada depois de mover o vínculo (GR8-LV)", montar: (h, a) => travarReligacaoAposMover(h, a.identityId) },
  ];

  for (const caso of casos) {
    test(`${caso.nome}: a barreira da família A segura a concessão de A e NÃO segura a concessão nem a criação da família B`, { timeout: 120_000 }, async () => {
      const h = await harness();
      // Tudo o que as duas famílias precisam nasce ANTES da barreira: o fixture escreve como administrador, sem prazo.
      const a = await novaFamilia(h, "isoa", { pairs: 1 });
      const zA = await patioNoGrupo(h, a, "isoa");
      const adminZA = await administradorDe(h, zA);
      const b = await novaFamilia(h, "isob", { pairs: 1 });
      const zB = await patioNoGrupo(h, b, "isob");
      const adminZB = await administradorDe(h, zB);
      const xB = b.orgs[0]!;
      const adminXB = await administradorDe(h, xB.tenantId);
      const novoEmailB = `iso-nova-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;

      const barreira = await caso.montar(h, a, zA);
      let concessaoA: Promise<Resposta> | undefined;
      let concessaoB: Promise<Resposta> | undefined;
      let criacaoB: Promise<Resposta> | undefined;
      let desfechos: { concessao: Desfecho; criacao: Desfecho } | undefined;

      try {
        concessaoA = call(h, "/api/v1/users/access-grants", { method: "POST", headers: adminZA.headers, body: { cpf: "11144477735", email: a.email, name: "Técnico do grupo A", scopes: [{ scope_type: "ORGANIZATION" }] } });
        // Controle positivo: a barreira SEGURA a concessão da própria família (senão a prova abaixo seria vazia).
        const controle = await bloqueadoOuRespondeu(h, concessaoA, [barreira.pid]);
        if (controle.desfecho !== "bloqueado") {
          const resposta = await concessaoA;
          assert.fail(`a barreira não segurou a concessão da própria família A (${caso.nome}): ${resposta.status} ${JSON.stringify(resposta.body).slice(0, 200)}`);
        }
        const presoA = controle.retrato;

        concessaoB = call(h, "/api/v1/users/access-grants", { method: "POST", headers: adminZB.headers, body: { cpf: "11144477735", email: b.email, name: "Técnico do grupo B", scopes: [{ scope_type: "ORGANIZATION" }] } });
        criacaoB = call(h, "/api/v1/users", { method: "POST", headers: adminXB.headers, body: { cpf: "11144477735", name: "Técnico novo B", email: novoEmailB, roles: ["field_technician"], scopes: [{ scope_type: "ORGANIZATION" }] } });
        const travados = [barreira.pid, presoA.pid];
        const [concessao, criacao] = await Promise.all([
          bloqueadoOuRespondeu(h, concessaoB, travados, [presoA.pid]),
          bloqueadoOuRespondeu(h, criacaoB, travados, [presoA.pid]),
        ]);
        desfechos = { concessao, criacao };
        // Vista a vizinha presa, a barreira SEGUE montada até ela responder: quem decide é o prazo de trava do
        // produto (o 503 `creation_unavailable` do CI), não um relógio do teste.
        if (concessao.desfecho === "bloqueado" || criacao.desfecho === "bloqueado") await Promise.allSettled([concessaoB, criacaoB]);
      } finally {
        barreira.soltar();
        await barreira.fim;
      }

      // A concessão de A só serve de controle positivo (a barreira segura a própria família, medido acima); o
      // desfecho dela depende de quanto a vizinha levou e é coberto pelas corridas de senha, não por esta suíte.
      const [ra, rcb, rnb] = await Promise.all([concessaoA!, concessaoB!, criacaoB!]);
      console.log(
        `# SONDA ${caso.nome}: concessão B ${desfechos?.concessao.desfecho} → ${rcb.status} · criação B ${desfechos?.criacao.desfecho} → ${rnb.status} · concessão A ${ra.status}`,
      );

      assert.deepEqual(desfechos?.concessao, { desfecho: "respondeu" }, `a concessão de B ficou presa na barreira de A (${caso.nome})`);
      assert.deepEqual(desfechos?.criacao, { desfecho: "respondeu" }, `a criação em B ficou presa na barreira de A (${caso.nome})`);
      assert.equal(rcb.status, 201, `concessão de B ${rcb.status} ${JSON.stringify(rcb.body).slice(0, 200)}`);
      assert.equal(rnb.status, 201, `criação em B ${rnb.status} ${JSON.stringify(rnb.body).slice(0, 200)}`);
    });
  }
}

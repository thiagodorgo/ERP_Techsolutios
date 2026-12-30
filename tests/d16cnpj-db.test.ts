import { after, test } from "node:test";
import assert from "node:assert/strict";
import { montarSessaoReal, desmontarSessaoReal, novaOrganizacao } from "./helpers/users-seg-desativado-sessao.js";
import { novaPessoa } from "./helpers/work-order-yard.js";
import { lookupReceita } from "../src/modules/branches/branch-receita.js";
import { receitaFields } from "../src/modules/branches/branch-receita-apply.js";
import { withTenantRls } from "../src/database/rls.js";

const CNPJ = "11222333000181";

// Um arnês por arquivo: o app guarda o cliente do primeiro, e um segundo arnês entraria com o papel já removido (login 500).
let montada: ReturnType<typeof montarSessaoReal> | undefined;
const sessao = () => (montada ??= montarSessaoReal(process.env.DATABASE_URL!));
after(async () => { if (montada) await desmontarSessaoReal(await montada); });

function comProvedor() {
  process.env.SERPRO_CNPJ_API_KEY = "fake";
  process.env.SERPRO_CNPJ_BASE_URL = "https://example.invalid";
}

async function pessoaDasDuasOrganizacoes(h: Awaited<ReturnType<typeof montarSessaoReal>>) {
  const orgA = await novaOrganizacao(h, "d16A");
  const orgB = await novaOrganizacao(h, "d16B");
  const a = await novaPessoa(h, orgA.tenantId, "tenant_admin", "empresa");
  const b = await novaPessoa(h, orgB.tenantId, "tenant_admin", "empresa");
  return { orgA, orgB, a, b };
}

// O contador mensal é GLOBAL (sem tenant_id): não sai na limpeza por organização de desmontarSessaoReal.
async function zerarUsoGlobal(h: Awaited<ReturnType<typeof montarSessaoReal>>) {
  await h.admin.$executeRaw`DELETE FROM branch_receita_monthly_usage`;
}

test("T-R1/R3/R5/R6/R14 reserva, estorno idempotente, cache e teto mensal", async () => {
  const h = await sessao();
  const saved = { ...process.env };
  try {
    comProvedor();
    await zerarUsoGlobal(h);
    const { tenantId } = await novaOrganizacao(h, "d16cnpj");
    const { userId } = await novaPessoa(h, tenantId, "tenant_admin", "empresa");
    const actor = { tenantId, userId };
    let calls = 0;
    const config = {
      limit: 1, ttlHours: 24,
      provider: async () => {
        calls++;
        if (calls === 1) return { status: 503 };
        return { status: 200, result: { cnpj: CNPJ, situation: { status: "ATIVA", statusDate: "2026-10-01" } } };
      },
    };
    assert.equal((await lookupReceita(actor, CNPJ, config)).status, 503);        // falha não bilhetada → estorna 1 cota
    assert.equal((await lookupReceita(actor, CNPJ, config)).status, 200);        // a cota devolvida é reusada
    assert.equal((await lookupReceita(actor, CNPJ, config)).status, 200);        // cache hit, não bilheta
    assert.equal((await lookupReceita(actor, CNPJ, { ...config, ttlHours: 0 })).status, 429); // teto atingido
    assert.equal(calls, 2);

    const [line] = await h.admin.$queryRaw<Array<{ used_count: number }>>`
      SELECT used_count FROM branch_receita_monthly_usage`;
    assert.equal(line!.used_count, 1);
    const [failed] = await h.admin.$queryRaw<Array<{ status: string; billed: boolean; failure_reason: string | null }>>`
      SELECT status, billed, failure_reason FROM branch_receita_lookups
       WHERE tenant_id = ${tenantId}::uuid AND status = 'FAILED'`;
    assert.equal(failed!.billed, false);
    assert.equal(failed!.failure_reason, "provider_unavailable");
  } finally {
    process.env = saved;
  }
});

test("T-R3: 401, 500 e tempo esgotado devolvem a vaga com a razão guardada", async () => {
  const h = await sessao();
  const saved = { ...process.env };
  try {
    comProvedor();
    await zerarUsoGlobal(h);
    const { tenantId } = await novaOrganizacao(h, "receita-estorno");
    const { userId } = await novaPessoa(h, tenantId, "tenant_admin", "empresa");
    const actor = { tenantId, userId };
    for (const status of [401, 500]) {
      const reply = await lookupReceita(actor, CNPJ, { limit: 1, provider: async () => ({ status }) });
      assert.equal(reply.status, 503);
      assert.equal(reply.body.error?.reason, "provider_unavailable");
    }
    const timedOut = await lookupReceita(actor, CNPJ, {
      limit: 1,
      timeoutMs: 25,
      provider: () => new Promise(() => undefined),
    });
    assert.equal(timedOut.status, 503);
    const [usage] = await h.admin.$queryRaw<{ used_count: number }[]>`
      SELECT used_count FROM branch_receita_monthly_usage`;
    assert.equal(usage?.used_count, 0);
    const rows = await h.admin.$queryRaw<{ failure_reason: string; status: string; billed: boolean }[]>`
      SELECT failure_reason, status, billed FROM branch_receita_lookups
      WHERE tenant_id = ${tenantId}::uuid ORDER BY failure_reason`;
    assert.deepEqual(rows, [
      { failure_reason: "provider_unavailable", status: "FAILED", billed: false },
      { failure_reason: "provider_unavailable", status: "FAILED", billed: false },
      { failure_reason: "timeout", status: "FAILED", billed: false },
    ]);
  } finally {
    process.env = saved;
  }
});

test("T-R13 corrida na última vaga: exatamente o teto é consumido entre duas organizações", async () => {
  const h = await sessao();
  const saved = { ...process.env };
  try {
    comProvedor();
    await zerarUsoGlobal(h);
    const { orgA, orgB, a, b } = await pessoaDasDuasOrganizacoes(h);
    const provider = async () => ({ status: 200, result: { cnpj: CNPJ, situation: { status: "ATIVA", statusDate: "2026-10-01" } } });
    const config = { limit: 2, ttlHours: 0, provider };
    const results = await Promise.all([
      lookupReceita({ tenantId: orgA.tenantId, userId: a.userId }, CNPJ, config),
      lookupReceita({ tenantId: orgA.tenantId, userId: a.userId }, CNPJ, config),
      lookupReceita({ tenantId: orgB.tenantId, userId: b.userId }, CNPJ, config),
      lookupReceita({ tenantId: orgB.tenantId, userId: b.userId }, CNPJ, config),
    ]);
    const ok = results.filter((r) => r.status === 200).length;
    const limitado = results.filter((r) => r.status === 429).length;
    assert.equal(ok, 2);
    assert.equal(limitado, 2);

    const [line] = await h.admin.$queryRaw<Array<{ used_count: number }>>`
      SELECT used_count FROM branch_receita_monthly_usage`;
    assert.equal(line!.used_count, 2);
  } finally {
    process.env = saved;
  }
});

test("T-R15 isolamento: cache de uma organização não serve a outra e RLS blinda as lookups", async () => {
  const h = await sessao();
  const saved = { ...process.env };
  try {
    comProvedor();
    await zerarUsoGlobal(h);
    const { orgA, orgB, a, b } = await pessoaDasDuasOrganizacoes(h);
    let calls = 0;
    const provider = async () => { calls++; return { status: 200, result: { cnpj: CNPJ, situation: { status: "ATIVA", statusDate: "2026-10-01" } } }; };
    const config = { limit: 10, ttlHours: 24, provider };

    assert.equal((await lookupReceita({ tenantId: orgA.tenantId, userId: a.userId }, CNPJ, config)).status, 200);
    const deNovoEmA = await lookupReceita({ tenantId: orgA.tenantId, userId: a.userId }, CNPJ, config);
    assert.equal(deNovoEmA.body.data.cached, true);
    assert.equal(calls, 1, "cache hit em A não chama o provedor");

    // B consulta o MESMO CNPJ: o cache de A não serve B — nova chamada e lookup própria.
    const emB = await lookupReceita({ tenantId: orgB.tenantId, userId: b.userId }, CNPJ, config);
    assert.equal(emB.status, 200);
    assert.equal(emB.body.data.cached, false);
    assert.equal(calls, 2);

    // Leitura sob o papel efêmero (NOSUPERUSER NOBYPASSRLS) no contexto de cada organização.
    const contar = async (tenantId: string) => {
      const [row] = await withTenantRls(h.client, tenantId, async (tx) => {
        return tx.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM branch_receita_lookups`;
      });
      return row!.n;
    };
    assert.equal(await contar(orgA.tenantId), 2, "A vê as próprias 2 lookups");
    assert.equal(await contar(orgB.tenantId), 1, "B vê só a própria lookup (não as 2 de A)");

    await h.admin.$executeRaw`
      UPDATE branch_receita_lookups SET created_at = now() - interval '48 hours'
      WHERE tenant_id = ${orgA.tenantId}::uuid`;
    const expirado = await lookupReceita({ tenantId: orgA.tenantId, userId: a.userId }, CNPJ, config);
    assert.equal(expirado.status, 200);
    assert.equal(expirado.body.data?.cached, false);
    assert.equal(expirado.body.data?.usage.used, 3);
    assert.equal(calls, 3, "cache expirado consulta e consome uma vez");
  } finally {
    process.env = saved;
  }
});

test("T-R2(A2) 404 vira RECEITA_NOT_FOUND bilhetada e A1: consulta não muta branches", async () => {
  const h = await sessao();
  const saved = { ...process.env };
  try {
    comProvedor();
    await zerarUsoGlobal(h);
    const { tenantId } = await novaOrganizacao(h, "d16cnpjA2");
    const { userId } = await novaPessoa(h, tenantId, "tenant_admin", "empresa");
    const actor = { tenantId, userId };
    let calls = 0;
    const config = { limit: 10, ttlHours: 0, provider: async () => { calls++; return { status: 404 }; } };

    const res = await lookupReceita(actor, CNPJ, config);
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, "RECEITA_NOT_FOUND");
    assert.equal(res.body.error.reason, "not_found");
    assert.doesNotMatch(JSON.stringify(res.body), /inexist|n[aã]o existe|not exist/i);
    assert.equal(calls, 1);

    const [row] = await h.admin.$queryRaw<Array<{ status: string; billed: boolean }>>`
      SELECT status, billed FROM branch_receita_lookups WHERE tenant_id = ${tenantId}::uuid`;
    assert.equal(row!.status, "NOT_FOUND");
    assert.equal(row!.billed, true, "404 é consulta bilhetada: contador não é estornado");

    const [usageRow] = await h.admin.$queryRaw<Array<{ used_count: number }>>`
      SELECT used_count FROM branch_receita_monthly_usage`;
    assert.equal(usageRow!.used_count, 1);

    // A1/T-R11: uma consulta FOUND não grava em branches e guarda só a projeção autorizada.
    const [before] = await h.admin.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM branches WHERE tenant_id = ${tenantId}::uuid`;
    const ok = await lookupReceita(actor, CNPJ, {
      limit: 10, ttlHours: 0,
      provider: async () => ({ status: 200, result: {
        cnpj: CNPJ, legalName: "Empresa sintética", qsa: [{ cpf: "dado fora do contrato" }],
        address: { street: "Rua Exemplo", bucket: "dado fora do contrato" },
        situation: { status: "ATIVA", statusDate: "2026-10-01", token: "dado fora do contrato" },
      } }),
    });
    assert.equal(ok.status, 200);
    const [after] = await h.admin.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM branches WHERE tenant_id = ${tenantId}::uuid`;
    assert.equal(before!.n, after!.n);
    assert.equal(before!.n, 0);

    const [found] = await h.admin.$queryRaw<Array<{ status: string; billed: boolean; result: unknown }>>`
      SELECT status, billed, result FROM branch_receita_lookups
       WHERE tenant_id = ${tenantId}::uuid AND status = 'FOUND'`;
    assert.equal(found!.billed, true);
    assert.deepEqual(found!.result, {
      legalName: "Empresa sintética", tradeName: null,
      address: { street: "Rua Exemplo", number: null, complement: null, district: null, city: null, state: null, postalCode: null, ibgeCode: null },
      primaryCnae: { code: null, description: null },
      situation: { status: "ATIVA", statusDate: "2026-10-01" },
    });
    assert.deepEqual(ok.body.data?.result, found!.result);
  } finally {
    process.env = saved;
  }
});
// T-R9 (A9) — envelope das respostas: 200/404/429/503 nunca expõem tenant/token/path/bucket/base64/custo/QSA/CPF.
test("T-R9: o JSON das respostas 200/404/429/503 é allowlist sem tenant/token/path/bucket/base64/custo/QSA/CPF", async () => {
  const h = await sessao();
  const saved = { ...process.env };
  try {
    comProvedor();
    await zerarUsoGlobal(h);
    const org = await novaOrganizacao(h, "d16cnpj-envelope");
    const pessoa = await novaPessoa(h, org.tenantId, "tenant_admin", "empresa");
    const actor = { tenantId: org.tenantId, userId: pessoa.userId };
    const forbidden = /tenant[_-]?id|token|path|bucket|base64|custo|qsa|cpf|socios|capitalSocial/i;

    const bodies: string[] = [];
    const sujo = {
      cnpj: CNPJ, legalName: "Empresa sintética", qsa: [{ cpf: "fora do contrato" }],
      capitalSocial: "fora do contrato",
      address: { street: "Rua Exemplo", bucket: "fora do contrato", path: "fora do contrato", token: "fora do contrato" },
      situation: { status: "ATIVA", statusDate: "2026-10-01", base64: "fora do contrato" },
      tenant_id: org.tenantId,
    };

    const duzentos = await lookupReceita(actor, CNPJ, { limit: 10, ttlHours: 0, provider: async () => ({ status: 200, result: sujo }) });
    assert.equal(duzentos.status, 200);
    bodies.push(JSON.stringify(duzentos.body));

    const naoAchou = await lookupReceita(actor, CNPJ, { limit: 10, ttlHours: 0, provider: async () => ({ status: 404 }) });
    assert.equal(naoAchou.status, 404);
    bodies.push(JSON.stringify(naoAchou.body));

    // 429: consome a cota mínima e consulta de novo (ttl 0 → nova passagem, sem vaga).
    await zerarUsoGlobal(h);
    const primeiro = await lookupReceita(actor, CNPJ, { limit: 1, ttlHours: 0, provider: async () => ({ status: 200, result: sujo }) });
    assert.equal(primeiro.status, 200);
    const teto = await lookupReceita(actor, CNPJ, { limit: 1, ttlHours: 0, provider: async () => ({ status: 200, result: sujo }) });
    assert.equal(teto.status, 429);
    bodies.push(JSON.stringify(teto.body));

    const indisponivel = await lookupReceita(actor, CNPJ, { limit: 10, ttlHours: 0, provider: async () => ({ status: 503 }) });
    assert.equal(indisponivel.status, 503);
    bodies.push(JSON.stringify(indisponivel.body));

    for (const body of bodies) {
      assert.doesNotMatch(body, forbidden, `resposta vaza dado proibido: ${body}`);
      assert.equal(body.includes(org.tenantId), false, "tenant_id nunca aparece na resposta");
    }
  } finally {
    process.env = saved;
  }
});

// T-R18 (A15) — lookup de OUTRO tenant no apply → 404, sem vazar existência.
test("T-R18: apply com receitaLookupId de outro tenant devolve 404 e nada muda na filial", async () => {
  const h = await sessao();
  const saved = { ...process.env };
  try {
    comProvedor();
    await zerarUsoGlobal(h);
    const { orgA, orgB, a } = await pessoaDasDuasOrganizacoes(h);
    // A consulta (FOUND) e guarda a própria lookup.
    const found = await lookupReceita({ tenantId: orgA.tenantId, userId: a.userId }, CNPJ, {
      limit: 10, ttlHours: 0,
      provider: async () => ({ status: 200, result: { cnpj: CNPJ, situation: { status: "ATIVA", statusDate: "2026-10-01" } } }),
    });
    assert.equal(found.status, 200);
    const lookupId = found.body?.data?.lookupId as string;
    assert.ok(lookupId, "a consulta devolve o id da lookup");

    // Em B, sob RLS de B, a mesma lookup não existe → 404.
    await assert.rejects(
      withTenantRls(h.client, orgB.tenantId, async (tx) => receitaFields(tx, orgB.tenantId, lookupId, CNPJ)),
      { statusCode: 404, reason: "not_found" },
    );
    // Em A, a própria lookup aplica (controle positivo do mesmo arnês).
    const fields = await withTenantRls(h.client, orgA.tenantId, async (tx) => receitaFields(tx, orgA.tenantId, lookupId, CNPJ));
    assert.equal(fields.receita_status, "ATIVA");
  } finally {
    process.env = saved;
  }
});

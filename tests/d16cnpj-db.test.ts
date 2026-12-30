import { after, test } from "node:test";
import assert from "node:assert/strict";
import { montarSessaoReal, desmontarSessaoReal, novaOrganizacao } from "./helpers/users-seg-desativado-sessao.js";
import { novaPessoa } from "./helpers/work-order-yard.js";
import { lookupReceita } from "../src/modules/branches/branch-receita.js";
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

    // A1: uma consulta FOUND (ou qualquer lookup) nunca muda a tabela branches.
    const [before] = await h.admin.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM branches WHERE tenant_id = ${tenantId}::uuid`;
    const ok = await lookupReceita(actor, CNPJ, {
      limit: 10, ttlHours: 0,
      provider: async () => ({ status: 200, result: { cnpj: CNPJ, situation: { status: "ATIVA", statusDate: "2026-10-01" } } }),
    });
    assert.equal(ok.status, 200);
    const [after] = await h.admin.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM branches WHERE tenant_id = ${tenantId}::uuid`;
    assert.equal(before!.n, after!.n);
    assert.equal(before!.n, 0);

    const [found] = await h.admin.$queryRaw<Array<{ status: string; billed: boolean }>>`
      SELECT status, billed FROM branch_receita_lookups
       WHERE tenant_id = ${tenantId}::uuid AND status = 'FOUND'`;
    assert.equal(found!.billed, true);
  } finally {
    process.env = saved;
  }
});
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import test, { after } from "node:test";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { withUtcSessionTimezone } from "../src/database/pg-connection.js";
import { credenciais, desmontarArnes, montarArnes, novaFamilia, type Arnes } from "./bapporg2s_familia-helper.js";

function criarClienteParaCarga(url: string): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString: withUtcSessionTimezone(url),
      max: 10,
      idleTimeoutMillis: 0,
      connectionTimeoutMillis: 30_000,
    }),
  });
}

// -----------------------------------------------------------------------------------------------
// B-APP-ORG-2S, fatia S2p — trava HC1b (Emenda 1.8.3 §6, l.227; entrou na S2p pela 1.8.3.11 §4). Entrar sem
// organização com 3 pares, senha certa e senha errada, 12 medidas de cada, já com a validade e a conta da
// senha: o trabalho ANTES do piso não pode crescer em ordem de grandeza (piso de 400 ms). O gate tem três
// partes: as unidades determinísticas caras — uma listagem, três verificações scrypt sequenciais e uma
// única transição final por tentativa —, a MEDIANA do residual (total menos a soma das fases) abaixo de
// 50 ms, por forma, e a MEDIANA das 12 amostras de relógio abaixo de 300 ms, por forma, esta última só
// como trava quando HC1B_RELOGIO vale exatamente "gate".
//
// D-DONO-0412-HC1B-OPCAO-A (opção A do dono, 04/12): o teto de 300 ms não muda e segue reprovando no passo
// dedicado do CI "Route HC1b latency suite alone", que exporta HC1B_RELOGIO=gate. Fora dele o relógio é
// publicado e o veredito fica com a contagem de trabalho e com o residual, que não dependem da carga da
// máquina. No GitHub (GITHUB_ACTIONS=true) a ausência de HC1B_RELOGIO=gate reprova ANTES de medir: falha
// fechada, para o passo dedicado não sumir em silêncio. Ligar HC1B_RELOGIO=gate numa estação ocupada
// reproduz o vermelho por carga — é escolha explícita de quem ligou.
//
// Como se mede: o `AnonymousLoginService` montado com as MESMAS dependências da produção (`auth.routes.ts`,
// a montagem do serviço anônimo), ligadas ao runtime real no papel sem bypass; só duas trocas: a listagem de
// candidatos pelo administrador (a migração deixa a função sem EXECUTE para o papel efêmero) e o `sleep` do
// piso, que não espera: o tempo da chamada passa a ser só o trabalho. Uma chamada de aquecimento de cada forma
// fica FORA das 12 e é publicada à parte; três rodadas de aquecimento por forma estabilizam conexão, plano e
// JIT antes da primeira amostra. Um serviço novo por chamada (o balde por e-mail não é o que se mede) e o
// contador zerado entre as erradas (para o bloqueio não encurtar o caminho medido). O gate anterior usava o
// máximo de uma amostra < 300 ms; no runner compartilhado, um pico isolado de CPU/GC/scheduling reprovava sem
// mudar a quantidade de trabalho. A mediana mantém o teto de 300 ms e absorve o pico isolado; a contagem
// abaixo falha de modo determinístico para N+1.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

type ModoRelogio = { readonly modo: "gate" | "publica" } | { readonly erro: string };

const modoRelogio = (env: Record<string, string | undefined>): ModoRelogio => {
  if (env.HC1B_RELOGIO === "gate") {
    return { modo: "gate" };
  }

  if (env.GITHUB_ACTIONS === "true") {
    return { erro: "HC1b: no CI o relógio é trava — o passo dedicado precisa exportar HC1B_RELOGIO=gate" };
  }

  return { modo: "publica" };
};

if (!connectionString) {
  test("B-APP-ORG-2S S2p · HC1b exige DATABASE_URL e um PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e rode as migrações para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  let harnessPromise: Promise<Arnes> | undefined;
  const harness = (): Promise<Arnes> => (harnessPromise ??= montarArnes(connectionString, { criarCliente: criarClienteParaCarga }));

  after(async () => {
    const h = harnessPromise ? await harnessPromise.catch(() => undefined) : undefined;

    if (h) {
      await desmontarArnes(h);
    }
  });

  type PhaseTimings = { listCandidates: number; verify: number; finalize: number; registerFailure: number };
  type WorkUnits = { listCandidates: number; verifyCandidate: number; finalizeSuccess: number; registerFailure: number };
  const phaseSum = (p: PhaseTimings): number => p.listCandidates + p.verify + p.finalize + p.registerFailure;
  const fmtPhases = (p: PhaseTimings): string =>
    `cand ${p.listCandidates.toFixed(1)} · ver ${p.verify.toFixed(1)} · fin ${p.finalize.toFixed(1)} · reg ${p.registerFailure.toFixed(1)}`;

  test("HC1b — Entrar sem organização com 3 pares: o trabalho antes do piso tem mediana < 300 ms", { timeout: 900_000 }, async () => {
    const relogio = modoRelogio(process.env);

    if ("erro" in relogio) {
      assert.fail(relogio.erro);
    }

    const relogioEhTrava = relogio.modo === "gate";
    const h = await harness();
    const f = await novaFamilia(h, "hc1b");
    const [{ AnonymousLoginService }, { getLocalAuthLoginService }, { listLoginCandidatesViaFunction }, { ANONYMOUS_LOGIN_MIN_LATENCY_MS }] =
      await Promise.all([
        import("../src/modules/auth/services/anonymous-login.service.js"),
        import("../src/modules/auth/auth-runtime.js"),
        import("../src/modules/auth/repositories/login-candidates.repository.js"),
        import("../src/modules/auth/anonymous-login.constants.js"),
      ]);
    const loginService = await getLocalAuthLoginService();

    assert.equal(ANONYMOUS_LOGIN_MIN_LATENCY_MS, 400, "o piso é de 400 ms");

    // B-LEG-M12-03V (Emenda 2 do estudo do #709, A7) — TEMPO POR FASE: cada dependência injetada é
    // cronometrada, para um estouro futuro dizer ONDE esteve o trabalho (listagem de candidatos,
    // verificação de senha, finalização/registro no banco) e quanto foi ruído de runner (o residual
    // "serviço" = total − Σ fases, que cobre orquestração do serviço e scheduling do event loop).
    // O piso de 400 ms e a regra de autenticação não mudam. O relógio volta a ser gate pela mediana das 12
    // amostras; as unidades de trabalho pegam N+1 mesmo quando o ruído do runner esconde o custo no relógio.
    async function measure(password: string): Promise<{
      readonly ms: number;
      readonly kind: string;
      readonly slept: number | null;
      readonly phases: PhaseTimings;
      readonly work: WorkUnits;
    }> {
      let slept: number | null = null;
      const phases: PhaseTimings = { listCandidates: 0, verify: 0, finalize: 0, registerFailure: 0 };
      const work: WorkUnits = { listCandidates: 0, verifyCandidate: 0, finalizeSuccess: 0, registerFailure: 0 };
      const service = new AnonymousLoginService({
        listCandidates: async (email) => {
          work.listCandidates += 1;
          const startedPhase = performance.now();
          try {
            return (await listLoginCandidatesViaFunction(h.admin, email)).map((row) => ({ tenantId: row.tenant_id, userId: row.user_id }));
          } finally {
            phases.listCandidates += performance.now() - startedPhase;
          }
        },
        verifyCandidate: async (tenantId, email, candidatePassword, verifyPasswordFn) => {
          work.verifyCandidate += 1;
          const startedPhase = performance.now();
          try {
            return await loginService.verifyAnonymousCandidate({ tenant_id: tenantId, email, password: candidatePassword }, verifyPasswordFn);
          } finally {
            phases.verify += performance.now() - startedPhase;
          }
        },
        finalizeSuccess: async (tenantId, credentialId, user, roleCount, auditContext) => {
          work.finalizeSuccess += 1;
          const startedPhase = performance.now();
          try {
            return await loginService.finalizeAnonymousLogin(tenantId, credentialId, user, roleCount, auditContext);
          } finally {
            phases.finalize += performance.now() - startedPhase;
          }
        },
        registerFailure: async (tenantId, credentialId, email, auditContext) => {
          work.registerFailure += 1;
          const startedPhase = performance.now();
          try {
            return await loginService.registerAnonymousFailure(tenantId, credentialId, email, auditContext);
          } finally {
            phases.registerFailure += performance.now() - startedPhase;
          }
        },
        sleep: async (ms) => {
          slept = ms;
        },
      });
      const started = performance.now();
      const outcome = await service.attempt({ email: f.email, password });
      const ms = performance.now() - started;

      return { ms, kind: (outcome as { kind: string }).kind, slept, phases, work };
    }

    async function zerar(): Promise<void> {
      await h.admin.localAuthCredential.updateMany({
        where: { OR: f.orgs.map((org) => ({ tenant_id: org.tenantId, user_id: org.userId })) },
        data: { failed_attempts: 0, locked_until: null },
      });
    }

    let warmRight = await measure(f.password);
    let warmWrong = await measure("errada");

    for (let round = 1; round < 3; round += 1) {
      await zerar();
      warmRight = await measure(f.password);
      warmWrong = await measure("errada");
    }

    await zerar();

    const right: number[] = [];
    const wrong: number[] = [];
    const rightPhases: PhaseTimings[] = [];
    const wrongPhases: PhaseTimings[] = [];

    for (let i = 0; i < 12; i += 1) {
      const ok = await measure(f.password);

      assert.equal(ok.kind, "success", "HC1b: a senha certa entra (os 3 pares colapsam)");
      assert.deepEqual(
        ok.work,
        { listCandidates: 1, verifyCandidate: 3, finalizeSuccess: 1, registerFailure: 0 },
        "HC1b: a senha certa faz 1 listagem + 3 scrypt + 1 finalização, sem N+1",
      );
      right.push(ok.ms);
      rightPhases.push(ok.phases);

      const bad = await measure("errada");

      assert.equal(bad.kind, "invalid");
      assert.deepEqual(
        bad.work,
        { listCandidates: 1, verifyCandidate: 3, finalizeSuccess: 0, registerFailure: 1 },
        "HC1b: a senha errada faz 1 listagem + 3 scrypt + 1 cobrança, sem N+1",
      );
      wrong.push(bad.ms);
      wrongPhases.push(bad.phases);
      await zerar();
    }

    // A conta da senha rodou nas 12 erradas (cada uma somou nos 3 pares antes de zerar): confere a última forma.
    assert.equal((await measure("errada")).kind, "invalid");
    assert.deepEqual((await credenciais(h, f)).map((row) => row.failed_attempts), [1, 1, 1], "HC1b: a errada soma nos 3 pares");

    const fmt = (values: number[]) => values.map((value) => value.toFixed(1)).join(", ");
    const median = (values: number[]): number => {
      const sorted = [...values].sort((left, right) => left - right);
      const middle = Math.floor(sorted.length / 2);
      return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
    };
    const maxPhases = (samples: PhaseTimings[]): PhaseTimings =>
      samples.reduce(
        (acc, p) => ({
          listCandidates: Math.max(acc.listCandidates, p.listCandidates),
          verify: Math.max(acc.verify, p.verify),
          finalize: Math.max(acc.finalize, p.finalize),
          registerFailure: Math.max(acc.registerFailure, p.registerFailure),
        }),
        { listCandidates: 0, verify: 0, finalize: 0, registerFailure: 0 },
      );
    const residual = (ms: number, p: PhaseTimings): number => ms - phaseSum(p);
    const slowest = (samples: number[]): number => samples.indexOf(Math.max(...samples));
    const breakdown = (samples: number[], phases: PhaseTimings[], label: string): string => {
      const i = slowest(samples);
      return `${label}: máx ${samples[i]!.toFixed(1)} ms — fases ${fmtPhases(phases[i]!)}`;
    };

    console.log(`HC1b aquecimento: certa ${warmRight.ms.toFixed(1)} ms (${warmRight.kind}), errada ${warmWrong.ms.toFixed(1)} ms (${warmWrong.kind})`);
    console.log(`HC1b certa (12): ${fmt(right)} | mediana ${median(right).toFixed(1)} ms | máx ${Math.max(...right).toFixed(1)} ms`);
    console.log(`HC1b errada (12): ${fmt(wrong)} | mediana ${median(wrong).toFixed(1)} ms | máx ${Math.max(...wrong).toFixed(1)} ms`);
    console.log(`HC1b fases certa — máx por fase: ${fmtPhases(maxPhases(rightPhases))} | residual(serviço/runner) máx: ${Math.max(...right.map((ms, i) => residual(ms, rightPhases[i]!))).toFixed(1)} ms`);
    console.log(`HC1b fases errada — máx por fase: ${fmtPhases(maxPhases(wrongPhases))} | residual(serviço/runner) máx: ${Math.max(...wrong.map((ms, i) => residual(ms, wrongPhases[i]!))).toFixed(1)} ms`);

    console.log(`HC1b diagnóstico certa — ${breakdown(right, rightPhases, "amostra lenta")}`);
    console.log(`HC1b diagnóstico errada — ${breakdown(wrong, wrongPhases, "amostra lenta")}`);

    const residualRight = median(right.map((ms, i) => residual(ms, rightPhases[i]!)));
    const residualWrong = median(wrong.map((ms, i) => residual(ms, wrongPhases[i]!)));

    assert.ok(
      residualRight < 50,
      `HC1b: a mediana do residual (tempo do próprio serviço) da senha certa fica abaixo de 50 ms (veio ${residualRight.toFixed(1)} ms)`,
    );
    assert.ok(
      residualWrong < 50,
      `HC1b: a mediana do residual (tempo do próprio serviço) da senha errada fica abaixo de 50 ms (veio ${residualWrong.toFixed(1)} ms)`,
    );

    if (relogioEhTrava) {
      assert.ok(
        median(right) < 300,
        `HC1b: a mediana das 12 amostras da senha certa fica abaixo do teto de 300 ms (veio ${median(right).toFixed(1)} ms)`,
      );
      assert.ok(
        median(wrong) < 300,
        `HC1b: a mediana das 12 amostras da senha errada fica abaixo do teto de 300 ms (veio ${median(wrong).toFixed(1)} ms)`,
      );
    } else {
      console.log("HC1b relógio: publicado; só é trava no passo dedicado do CI");
    }
  });
}

test("HC1b-modo — o relógio só é trava com HC1B_RELOGIO=gate e falha fechado no CI", () => {
  assert.deepEqual(modoRelogio({}), { modo: "publica" });
  assert.deepEqual(modoRelogio({ HC1B_RELOGIO: "gate" }), { modo: "gate" });
  assert.deepEqual(modoRelogio({ GITHUB_ACTIONS: "true", HC1B_RELOGIO: "gate" }), { modo: "gate" });

  const semVariavel = modoRelogio({ GITHUB_ACTIONS: "true" });

  if ("modo" in semVariavel) {
    assert.fail("HC1b-modo: no GitHub sem HC1B_RELOGIO=gate o modo tem de ser erro");
  }

  assert.match(semVariavel.erro, /no CI o relógio é trava/);

  const valorErrado = modoRelogio({ GITHUB_ACTIONS: "true", HC1B_RELOGIO: "1" });

  if ("modo" in valorErrado) {
    assert.fail("HC1b-modo: só o valor exato gate liga a trava do relógio");
  }

  assert.match(valorErrado.erro, /no CI o relógio é trava/);
});

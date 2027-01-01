import { createHmac } from "node:crypto";

import { env } from "../../../config/env.js";
import {
  InMemoryTokenBucketStore,
  TokenBucket,
  type TokenBucketStore,
} from "../../portal-shared/token-bucket.js";
import {
  ANONYMOUS_LOGIN_BUCKET,
  ANONYMOUS_LOGIN_MIN_LATENCY_MS,
  MAX_LOGIN_CANDIDATES,
} from "../anonymous-login.constants.js";
import { normalizeCredentialEmail } from "../repositories/local-auth-credential.repository.js";
import { hashPassword, verifyPassword } from "./password.service.js";
import type {
  AnonymousCandidateResult, AnonymousLockedRunner, AnonymousLoginOperations, LoginAuditGate,
  LocalAuthLoginService,
} from "./local-auth-login.service.js";
import type { LocalAuthLoginResult } from "../types/auth.types.js";

// -----------------------------------------------------------------------------------------------
// B-O6R-01 (§6 do plano) — login SEM organização (Forma B). O e-mail nunca decide (I1): a fonte
// só seleciona candidatos INTERNOS e a CREDENCIAL decide. Freios do canal anônimo (C2/S3/S4):
//   balde por e-mail (chave = HMAC com segredo derivado de JWT_SECRET, sobre o e-mail
//   NORMALIZADO pelo mesmo normalizador da função — crítico 7: sem isso o freio seria contornado
//   variando caixa/espaço) → 429;
//   teto de candidatos (MAX+1 linhas da fonte = 400 TENANT_ID_REQUIRED com ZERO scrypt — C7);
//   verificação ESTRITAMENTE SEQUENCIAL (nunca Promise.all — S3);
//   401 uniforme em 0 sucessos — INCLUSIVE candidato em lock (o 423 não existe no caminho
//   anônimo); 409 TENANT_SELECTION_REQUIRED com SOMENTE as organizações provadas;
//   piso de latência constante em TODOS os desfechos (padrão settle do authority-portal).
// O que o balde por e-mail NÃO fecha (declarado no B01): rotação de e-mails segue sem teto.
// B-O6R-07a (§3.5) FECHOU essa ponta com um balde por IP aplicado às DUAS vias em `auth.routes.ts`
// (`loginIpBucketKey` abaixo, LOGIN_IP_BUCKET nas constantes) — os dois baldes são independentes e
// o mais restritivo vence. SEGUE ABERTO e re-nomeado como `P-O6R-B07-RATE-LIMIT-DISTRIBUIDO`:
// balde multi-réplica (Redis) e política de X-Forwarded-For/proxy — decisão de infra, fora do
// bloco. In-process, por instância — store Redis-ready (plugável).
// -----------------------------------------------------------------------------------------------

export type AnonymousLoginOutcome =
  | { readonly kind: "rate_limited" }
  | { readonly kind: "tenant_id_required" }
  | { readonly kind: "invalid" }
  | {
      readonly kind: "selection_required";
      readonly tenants: ReadonlyArray<{ readonly id: string; readonly name: string }>;
    }
  | {
      readonly kind: "success";
      readonly tenantId: string;
      readonly login: Extract<LocalAuthLoginResult, { ok: true }>;
    };

export type AnonymousLoginCandidateRef = {
  readonly tenantId: string;
  readonly userId: string;
};

type AnonymousLoginDeps = {
  readonly listCandidates: (email: string) => Promise<AnonymousLoginCandidateRef[]>;
  readonly verifyCandidate: (
    tenantId: string,
    email: string,
    password: string,
    verifyPasswordFn: typeof verifyPassword,
  ) => Promise<AnonymousCandidateResult>;
  readonly finalizeSuccess: AnonymousLoginOperations["finalizeSuccess"];
  // B-O6R-07a CICLO 2 (C2·3) — cobrança da falha como ATO ÚNICO PÓS-VEREDICTO (em produção:
  // `LocalAuthLoginService.registerAnonymousFailure`, espelhado em `auth-runtime.ts` sob
  // withTenantRls). Opcional pela mesma razão estrutural das demais deps de arnês: dublês que não
  // exercem o ramo de falha não precisam dela; a fiação real SEMPRE a fornece (auth.routes.ts).
  readonly registerFailure?: (
    tenantId: string,
    credentialId: string,
    email: string,
    auditContext: { readonly ipAddress?: string; readonly userAgent?: string },
  ) => Promise<void>;
  // B-SEG-2FA-PASSE — com banco, conferir, contar e zerar rodam numa transação travada por família; sem ela
  // (dublês), as três deps acima são usadas soltas, na mesma ordem.
  readonly runLocked?: AnonymousLockedRunner;
  readonly verifyPasswordFn?: typeof verifyPassword;
  readonly bucketStore?: TokenBucketStore;
  readonly minLatencyMs?: number;
  readonly clock?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly logError?: (message: string, error: unknown) => void;
};

// Chave do balde por e-mail: HMAC-SHA256 com subchave derivada de JWT_SECRET por separação de
// domínio (zero env nova; precedente portal-crypto.ts:49-61). O e-mail entra NORMALIZADO
// (trim+lower — o mesmo normalizador da igualdade da função elevada): "A@X.com", "a@x.com" e
// " a@x.com " caem num ÚNICO balde.
export function anonymousEmailBucketKey(secret: string, email: string): string {
  const domainKey = createHmac("sha256", secret).update("anonymous-login-bucket-v1", "utf8").digest();

  return createHmac("sha256", domainKey).update(normalizeCredentialEmail(email), "utf8").digest("hex");
}

// B-O6R-07a (§3.5 do plano) — chave do balde por IP: MESMO idioma do balde por e-mail acima
// (HMAC-SHA256 com subchave derivada de JWT_SECRET por separação de domínio; zero env nova), com
// rótulo de domínio PRÓPRIO para que os dois baldes nunca colidam. O IP entra normalizado
// (trim + lower — hex de IPv6 varia de caixa) e NUNCA vai em claro para a chave do store.
export function loginIpBucketKey(secret: string, ip: string): string {
  const domainKey = createHmac("sha256", secret).update("login-ip-bucket-v1", "utf8").digest();

  return createHmac("sha256", domainKey).update(ip.trim().toLowerCase(), "utf8").digest("hex");
}

// O identificador é compartilhado pelo limite de tentativas e pela auditoria do link público.
export function purchaseQuoteShareIpHash(ip: string): string {
  return createHmac("sha256", env.JWT_SECRET).update("purchase-quote-share-ip\0").update(ip).digest("hex");
}

export class AnonymousLoginService {
  private readonly bucket: TokenBucket;
  private readonly verify: typeof verifyPassword;
  private readonly minLatencyMs: number;
  private readonly clock: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private dummyHashPromise: Promise<string> | undefined;

  constructor(private readonly deps: AnonymousLoginDeps) {
    this.bucket = new TokenBucket(
      deps.bucketStore ?? new InMemoryTokenBucketStore(),
      ANONYMOUS_LOGIN_BUCKET,
    );
    this.verify = deps.verifyPasswordFn ?? verifyPassword;
    this.minLatencyMs = deps.minLatencyMs ?? ANONYMOUS_LOGIN_MIN_LATENCY_MS;
    this.clock = deps.clock ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async attempt(input: {
    readonly email: string;
    readonly password: string;
    readonly ipAddress?: string;
    readonly userAgent?: string;
    readonly auditGate?: LoginAuditGate;
  }): Promise<AnonymousLoginOutcome> {
    const startMs = this.clock();
    const email = normalizeCredentialEmail(input.email);
    const bucketKey = anonymousEmailBucketKey(env.JWT_SECRET, email);
    const nowMs = Date.now();

    if (!this.bucket.wouldAllow(bucketKey, nowMs)) {
      return this.settle(startMs, { kind: "rate_limited" });
    }

    this.bucket.consume(bucketKey, nowMs);

    let candidates: AnonymousLoginCandidateRef[];

    try {
      candidates = await this.deps.listCandidates(email);
    } catch (error) {
      // Call-site BLINDADO (§3.8): 42501 (sem EXECUTE), 42883 (função ausente) ou qualquer
      // exceção da fonte → 401 uniforme, com log estruturado. A causa nunca vai ao corpo.
      this.deps.logError?.("anonymous login candidate source failed", error);

      return this.settle(startMs, { kind: "invalid" });
    }

    if (candidates.length === 0) {
      // Hash dummy: um scrypt real contra hash fixo — e-mail inexistente custa o mesmo que
      // senha errada (anti-oráculo de timing e de contagem).
      await this.verify(input.password, await this.dummyHash());

      return this.settle(startMs, { kind: "invalid" });
    }

    if (candidates.length > MAX_LOGIN_CANDIDATES) {
      // Sentinela do teto (a linha MAX+1): 400 nomeado, com ZERO scrypt (C7). Residual
      // declarado: o código revela "e-mail presente em mais de 3 organizações".
      return this.settle(startMs, { kind: "tenant_id_required" });
    }

    const outcome = this.deps.runLocked
      ? await this.deps.runLocked(candidates, (operations) => this.decide(input, email, candidates, operations))
      : await this.decide(input, email, candidates, this.deps);

    return this.settle(startMs, outcome);
  }

  // Do veredicto à cobrança/zeragem, sobre as operações recebidas.
  private async decide(
    input: { readonly password: string; readonly ipAddress?: string; readonly userAgent?: string; readonly auditGate?: LoginAuditGate },
    email: string,
    candidates: readonly AnonymousLoginCandidateRef[],
    operations: Pick<AnonymousLoginDeps, "verifyCandidate" | "finalizeSuccess" | "registerFailure">,
  ): Promise<AnonymousLoginOutcome> {
    // Estritamente sequencial (S3) — nunca Promise.all: o custo do pior caso é 3 scrypt em série.
    const successes: Array<{
      readonly candidate: AnonymousLoginCandidateRef;
      readonly result: Extract<AnonymousCandidateResult, { ok: true }>;
    }> = [];
    // C2·3 — candidatos COBRÁVEIS: só quem falhou a SENHA (o verify devolve `charge`). Quem está
    // em lock ou não existe no tenant nunca entra aqui — o lock não é combustível.
    const chargeableFailures: Array<{
      readonly tenantId: string;
      readonly credentialId: string;
      readonly failedAttempts: number;
    }> = [];

    for (const candidate of candidates) {
      const result = await operations.verifyCandidate(
        candidate.tenantId,
        email,
        input.password,
        this.verify,
      );

      if (result.ok) {
        successes.push({ candidate, result });
      } else if (result.charge) {
        chargeableFailures.push({
          tenantId: candidate.tenantId,
          credentialId: result.charge.credential_id,
          failedAttempts: result.charge.failed_attempts,
        });
      }
    }

    if (successes.length === 0) {
      // B-O6R-07a CICLO 2 (C2·3) — a cobrança é ATO ÚNICO PÓS-VEREDICTO: 1 requisição falhada =
      // ≤1 incremento (o MESMO UPDATE atômico do B01) + ≤1 linha de auditoria, contra EXATAMENTE
      // UM candidato — o de MENOR failed_attempts entre os que falharam a senha (empate → ordem
      // estável da lista). Sucesso em qualquer candidato ⇒ zero cobrança (este ramo nem roda).
      // Fica DEPOIS do laço e ANTES do settle: o piso de 400 ms segue cobrindo a escrita. A
      // corrida benigna entre requisições concorrentes afeta só a distribuição da cobrança, nunca
      // a atomicidade do incremento.
      if (chargeableFailures.length > 0 && operations.registerFailure) {
        const [target] = [...chargeableFailures].sort((a, b) => a.failedAttempts - b.failedAttempts);

        await operations.registerFailure(target.tenantId, target.credentialId, email, {
          ipAddress: input.ipAddress,
          userAgent: input.userAgent,
        });
      }

      // 401 uniforme — inclusive quando algum candidato estava em lock (sem 423 anônimo).
      return { kind: "invalid" };
    }

    const sameIdentity = collapsesToOneIdentity(
      successes.map((success) => success.result.identityId ?? null),
    );

    if (successes.length > 1 && !sameIdentity) {
      return {
        kind: "selection_required",
        tenants: successes.map((success) => ({
          id: success.result.tenant.id,
          name: success.result.tenant.name,
        })),
      };
    }

    const [winner] = successes;
    const { auditGate } = input;

    await operations.finalizeSuccess(
      winner.candidate.tenantId,
      winner.result.credential_id,
      { id: winner.result.user.id, email: winner.result.user.email },
      winner.result.roles.length,
      { ipAddress: input.ipAddress, userAgent: input.userAgent },
      auditGate && ((audit, tx) => auditGate(audit, winner.result.roles.map((role) => role.key), tx)),
    );

    return {
      kind: "success",
      tenantId: winner.candidate.tenantId,
      login: {
        ok: true,
        user: winner.result.user,
        tenant: winner.result.tenant,
        roles: winner.result.roles,
        mustChangePassword: winner.result.mustChangePassword,
      },
    };
  }

  // Piso de latência constante aplicado a TODOS os desfechos (espelho de
  // authority-portal.service.ts:190-198) — nenhuma via curta vira oráculo de timing.
  private async settle<T>(startMs: number, outcome: T): Promise<T> {
    const elapsed = this.clock() - startMs;

    if (elapsed < this.minLatencyMs) {
      await this.sleep(this.minLatencyMs - elapsed);
    }

    return outcome;
  }

  private dummyHash(): Promise<string> {
    this.dummyHashPromise ??= hashPassword(
      "anonymous-login-dummy-password-v1",
    ).then((result) => result.password_hash).catch((error: unknown) => {
      this.dummyHashPromise = undefined;
      throw error;
    });

    return this.dummyHashPromise;
  }
}

export function collapsesToOneIdentity(identityIds: readonly (string | null)[]): boolean {
  return identityIds.length > 1 && identityIds.every((id) => id !== null && id === identityIds[0]);
}

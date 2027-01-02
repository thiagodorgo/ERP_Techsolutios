import { randomUUID } from "node:crypto";

import {
  credentialRateKey,
  hasLeadingZeroNibbles,
  ipHash,
  issueChallenge,
  normalizeUsername,
  powDigest,
  type AntiAbuse,
  type AppendPortalAccessLogInput,
  type ChallengeStore,
  type PortalAccessLogRepository,
  type PortalOutcome,
  type PowChallenge,
} from "../portal-shared/index.js";
import { AUTHORITY_SCRYPT_PARAMS, verifyPassword, verifyPasswordDummy, type ScryptParams } from "./authority-password.js";
import { AUTHORITY_LOCATION_NOTICE_VERSION } from "./authority-location-notice.js";
import type { AuthorityCredentialLoginPort } from "./authority-credential.repository.js";
import type { AuthorityCredential } from "./authority-credential.types.js";
import type { AuthorityMobileSessionRepository } from "./authority-mobile-session.repository.js";
import { isSessionLive, signAuthorityMobileSession, verifyAuthorityMobileSession, type AuthorityMobileSessionClaims } from "./authority-mobile.session.js";
import { AUTHORITY_MOBILE_CAPABILITIES } from "./authority-mobile.routes.js";

// B-APP-AUTORIDADE-a (M-01) — gate de FRESCOR do desafio PoW no fluxo MOBILE (PoW MANUAL). O serviço mobile
// espelha verifySolution manualmente (consome-antes-de-checar) e usa ESTA função como o ÚNICO gate de expiração.
// Lança se o desafio estiver vencido; o chamador responde challenge_failed (a razão NUNCA vaza na resposta).
function assertChallengeFresh<T extends { readonly expiresAtMs: number }>(challenge: T): T {
  if (Date.now() > challenge.expiresAtMs) {
    throw new Error("PoW challenge expired.");
  }
  return challenge;
}

// B-APP-AUTORIDADE-a — BFF de AUTENTICAÇÃO do PWA mobile da AUTORIDADE. MESMO rigor anti-abuso do authority-portal
// (rate-limit por IP E credencial → PoW → lookup sob RLS → scrypt tempo-constante → sessão JWE PRÓPRIA audience
// mobile), com a DIFERENÇA estrutural da fatia a: a sessão é PERSISTENTE (o jti mora numa linha; o logout revoga) e
// o PoW é verificado MANUALMENTE (espelha verifySolution, mas com `assertChallengeFresh` — M-01 — como o ÚNICO gate
// de expiração, pois o caminho manual não passa por verifySolution). Anti-enumeração de username IDÊNTICA ao portal:
// inexistente ≡ senha-errada ≡ status≠ACTIVE ≡ bloqueado executam scrypt DUMMY (trabalho constante) e a RESPOSTA é
// UNIFORME; o outcome interno (CREDENTIAL_INVALID/LOCKED/AUTHENTICATED) vive SÓ no PortalAccessLog.

export type AuthorityMobileAuthDeps = {
  readonly tenantId: string; // BINDING de deploy do BFF móvel (Autoridade de hoje)
  readonly credentials: AuthorityCredentialLoginPort;
  readonly accessLog: PortalAccessLogRepository;
  readonly antiAbuse: AntiAbuse;
  readonly challengeStore: ChallengeStore;
  readonly sessionStore: AuthorityMobileSessionRepository;
  readonly logSecret: string;
  readonly sessionSecret: string; // PORTAL_AUTHORITY_MOBILE_SESSION_SECRET (≠ owner ≠ authority-portal ≠ ERP)
  readonly minLatencyMs: number; // piso constante — normaliza timing anti-enumeração
  readonly challengeTtlMs: number;
  readonly lockThreshold: number;
  readonly lockDurationMs: number;
  readonly sessionTtlSeconds?: number; // TTL da JWE (default AUTHORITY_MOBILE_SESSION_TTL_SECONDS = 30 dias)
  readonly scryptParams?: ScryptParams;
  readonly now?: () => number;
};

export type AuthorityMobileChallengeResult =
  | { readonly kind: "issued"; readonly challenge: PowChallenge }
  | { readonly kind: "rate_limited" };

export type AuthorityMobileLoginResponse = {
  readonly session: string;
  readonly authorityName: string;
  readonly locationNoticeRequired: boolean;
};

export type AuthorityMobileLoginResult =
  | { readonly kind: "authenticated"; readonly response: AuthorityMobileLoginResponse }
  | { readonly kind: "invalid" }
  | { readonly kind: "rate_limited" }
  | { readonly kind: "challenge_failed" };

export type AuthorityMobileBootstrapValue = {
  readonly principal_kind: "authority";
  readonly authorityName: string;
  readonly locationNoticeRequired: boolean;
  readonly unit: { readonly id: string } | null;
  readonly capabilities: readonly string[];
  readonly can_upload_photos: boolean;
};

export type AuthorityMobileBootstrapResult =
  | { readonly kind: "ok"; readonly value: AuthorityMobileBootstrapValue }
  | { readonly kind: "session_invalid" };

export type AuthorityMobilePrincipal = { readonly tenantId: string; readonly credentialId: string };

export type AuthorityMobileLogoutResult = { readonly kind: "revoked" };

function truncateUa(userAgent: string | undefined): string | undefined {
  if (!userAgent) return undefined;
  return userAgent.slice(0, 200);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class AuthorityMobileAuthService {
  private readonly clock: () => number;
  private readonly dummyParams: ScryptParams;

  constructor(private readonly deps: AuthorityMobileAuthDeps) {
    this.clock = deps.now ?? (() => Date.now());
    this.dummyParams = deps.scryptParams ?? AUTHORITY_SCRYPT_PARAMS;
    // Liga o SINK do PortalAccessLog ao repositório memory (paridade com o authority-portal).
    this.deps.credentials.bindAccessLog?.(this.deps.accessLog);
  }

  // POST /api/v1/mobile/authority/challenge — emite o desafio PoW (dificuldade progressiva por falhas do IP).
  async challenge(ctx: { ip: string; userAgent?: string }): Promise<AuthorityMobileChallengeResult> {
    const nowMs = this.clock();
    const ip = ipHash(this.deps.logSecret, ctx.ip);
    if (this.deps.antiAbuse.checkChallengeRate(ip, nowMs).limited) {
      return { kind: "rate_limited" };
    }
    const difficulty = this.deps.antiAbuse.difficultyFor(ip, nowMs);
    const challenge = issueChallenge(this.deps.challengeStore, difficulty, this.deps.challengeTtlMs, nowMs);
    await this.log("CHALLENGE_ISSUED", "ISSUED", { ip, ua: truncateUa(ctx.userAgent) });
    return { kind: "issued", challenge };
  }

  // POST /api/v1/auth/login (shape AUTORIDADE: username SEM email) — o coração da superfície credenciada móvel.
  async login(input: {
    readonly username: string;
    readonly password: string;
    readonly challengeId: string;
    readonly solution: string;
    readonly ip: string;
    readonly userAgent?: string;
  }): Promise<AuthorityMobileLoginResult> {
    const startMs = this.clock();
    const ip = ipHash(this.deps.logSecret, input.ip);
    const ua = truncateUa(input.userAgent);
    const username = normalizeUsername(input.username);
    const credKey = credentialRateKey(this.deps.logSecret, username);
    const nowMs = this.clock();

    // (1) Rate-limit por IP E por CREDENCIAL (mais restritivo vence) → 429 genérico + RATE_LIMITED.
    if (this.deps.antiAbuse.checkLoginRate(credKey, ip, nowMs).limited) {
      await this.log("LOGIN", "RATE_LIMITED", { ip, ua, credKey });
      return this.settle(startMs, { kind: "rate_limited" });
    }

    // (2) PoW MANUAL (M-01): desafio forjado/ausente/consumido/expirado/solução-errada → CHALLENGE_FAILED uniforme.
    //     A razão NUNCA vaza — só vai ao PortalAccessLog (mesma disciplina de §2.8 do owner/authority-portal).
    const challengeFail = async (): Promise<AuthorityMobileLoginResult> => {
      this.deps.antiAbuse.registerFailure(ip, nowMs);
      await this.log("LOGIN", "CHALLENGE_FAILED", { ip, ua, credKey });
      return this.settle(startMs, { kind: "challenge_failed" });
    };

    const challenge = this.deps.challengeStore.get(input.challengeId);
    if (!challenge || challenge.consumed) {
      if (challenge) this.deps.challengeStore.delete(input.challengeId);
      return challengeFail();
    }
    // Único gate de EXPIRAÇÃO do caminho manual (M-01): expirado → delete + falha uniforme.
    try {
      assertChallengeFresh(challenge);
    } catch {
      this.deps.challengeStore.delete(input.challengeId);
      return challengeFail();
    }
    // Consume-antes-de-checar (espelha verifySolution): solução errada também queima o desafio (anti brute-force
    // do MESMO challengeId).
    challenge.consumed = true;
    this.deps.challengeStore.put(input.challengeId, challenge);
    const digest = powDigest(challenge.salt, input.solution);
    if (!hasLeadingZeroNibbles(digest, challenge.difficulty)) {
      return challengeFail();
    }
    this.deps.challengeStore.delete(input.challengeId);

    // (3) Lookup por (tenant vinculado, username normalizado) sob RLS.
    const credential = await this.deps.credentials.findByUsername(this.deps.tenantId, username);

    // (3a) INEXISTENTE → scrypt DUMMY + resposta uniforme.
    if (!credential) {
      await verifyPasswordDummy(input.password, this.dummyParams);
      await this.log("LOGIN", "CREDENTIAL_INVALID", { ip, ua, credKey });
      return this.settle(startMs, { kind: "invalid" });
    }

    // (3b) status≠ACTIVE → DUMMY + resposta uniforme.
    if (credential.status !== "ACTIVE") {
      await verifyPasswordDummy(input.password, this.dummyParams);
      await this.log("LOGIN", "CREDENTIAL_INVALID", { ip, ua, credKey });
      return this.settle(startMs, { kind: "invalid" });
    }

    // (3b-2) Senha ainda não criada pelo link → DUMMY + a mesma resposta uniforme (B-CRED-AUTORIDADE-LINK).
    if (credential.accessStatus !== "PASSWORD_SET") {
      await verifyPasswordDummy(input.password, this.dummyParams);
      await this.log("LOGIN", "CREDENTIAL_INVALID", { ip, ua, credKey });
      return this.settle(startMs, { kind: "invalid" });
    }

    // (3c) LOCKOUT ativo → DUMMY + resposta uniforme (não revela que está bloqueada).
    if (credential.lockedUntil && credential.lockedUntil.getTime() > nowMs) {
      await verifyPasswordDummy(input.password, this.dummyParams);
      await this.log("LOGIN", "LOCKED", { ip, ua, credKey });
      return this.settle(startMs, { kind: "invalid" });
    }

    // (4) Verificação de senha em TEMPO CONSTANTE.
    const ok = await verifyPassword(input.password, credential.passwordHash);
    if (!ok) {
      const state = await this.deps.credentials.registerFailedLogin({
        tenantId: this.deps.tenantId,
        id: credential.id,
        threshold: this.deps.lockThreshold,
        lockDurationMs: this.deps.lockDurationMs,
        nowMs,
      });
      await this.log("LOGIN", state.lockedUntil ? "LOCKED" : "CREDENTIAL_INVALID", { ip, ua, credKey });
      return this.settle(startMs, { kind: "invalid" });
    }

    // (5) SUCESSO → PERSISTE o jti e compensa qualquer falha posterior revogando-o. O estado de login só é
    // carimbado depois de a sessão ter sido assinada e o log probatório ter sido gravado: resposta de erro não
    // pode coexistir com sessão viva nem com last_login_at de sucesso.
    const jti = randomUUID();
    await this.deps.sessionStore.create({ tenantId: this.deps.tenantId, jti });
    try {
      const session = await signAuthorityMobileSession(
        { jti, tenantId: this.deps.tenantId, credentialId: credential.id },
        { secret: this.deps.sessionSecret, ttlSeconds: this.deps.sessionTtlSeconds },
      );
      await this.log("LOGIN", "AUTHENTICATED", { ip, ua, credKey });
      await this.deps.credentials.resetLoginState(this.deps.tenantId, credential.id, new Date(nowMs));
      return this.settle(startMs, {
        kind: "authenticated",
        response: {
          session,
          authorityName: credential.authorityName,
          locationNoticeRequired: this.isLocationNoticeRequired(credential),
        },
      });
    } catch (error) {
      await this.deps.sessionStore.revoke(this.deps.tenantId, jti, new Date(this.clock()));
      throw error;
    }
  }

  // A quem pertence a sessão do app: JWE verifica ∧ organização casa ∧ jti vivo. `undefined` = sessão inválida. O estado da
  // credencial quem confere é o serviço chamado. Falha do banco LANÇA: erro técnico não pode virar "entre de novo".
  async authenticate(sessionToken: string | undefined): Promise<AuthorityMobilePrincipal | undefined> {
    const session = await this.authenticateSession(sessionToken);
    return session && { tenantId: session.tenantId, credentialId: session.credentialId };
  }

  async authenticateSession(sessionToken: string | undefined): Promise<AuthorityMobileSessionClaims | undefined> {
    let claims;
    try {
      claims = await verifyAuthorityMobileSession(sessionToken ?? "", { secret: this.deps.sessionSecret });
    } catch {
      return undefined;
    }
    if (claims.tenantId !== this.deps.tenantId) return undefined;
    const session = await this.deps.sessionStore.findByJti(claims.tenantId, claims.jti);
    if (!session || !isSessionLive(session)) return undefined;
    return { tenantId: claims.tenantId, credentialId: claims.credentialId, jti: claims.jti };
  }

  // Quem pode usar a posição do celular: sessão viva, credencial ACTIVE e aviso de localização vigente.
  async authorizePosition(sessionToken: string | undefined): Promise<{ tenantId: string; credentialId: string } | "session_invalid" | "notice_required"> {
    const principal = await this.authenticate(sessionToken);
    if (!principal) return "session_invalid";
    const credential = await this.deps.credentials.findById(this.deps.tenantId, principal.credentialId);
    if (!credential || credential.status !== "ACTIVE") return "session_invalid";
    return this.isLocationNoticeRequired(credential) ? "notice_required" : { tenantId: principal.tenantId, credentialId: credential.id };
  }

  // POST /api/v1/mobile/authority/bootstrap — reidratar o principal do app a partir da sessão PERSISTENTE. A sessão
  // só vale se: JWE verifica (issuer/audience/secreto) ∧ tenant casa ∧ linha do jti existe ∧ NÃO revogada ∧ credencial
  // ACTIVE. Qualquer falha ⇒ session_invalid uniforme (401, sem oráculo).
  async bootstrap(sessionToken: string | undefined): Promise<AuthorityMobileBootstrapResult> {
    let principal;
    try {
      principal = await this.authenticate(sessionToken);
    } catch {
      return { kind: "session_invalid" };
    }
    if (!principal) return { kind: "session_invalid" };

    const credential = await this.deps.credentials.findById(this.deps.tenantId, principal.credentialId);
    if (!credential || credential.status !== "ACTIVE") return { kind: "session_invalid" };

    return {
      kind: "ok",
      value: {
        principal_kind: "authority",
        authorityName: credential.authorityName,
        locationNoticeRequired: this.isLocationNoticeRequired(credential),
        unit: credential.authorityUnitId ? { id: credential.authorityUnitId } : null,
        capabilities: AUTHORITY_MOBILE_CAPABILITIES,
        can_upload_photos: credential.canUploadPhotos === true,
      },
    };
  }

  // POST /api/v1/mobile/authority/logout — revoga o jti da sessão (carimba revoked_at). IDEMPOTENTE: o 2º logout
  // tem o MESMO desfecho, e um token inválido/forjado também devolve `revoked` (sem oráculo).
  async logout(sessionToken: string | undefined): Promise<AuthorityMobileLogoutResult> {
    try {
      const claims = await verifyAuthorityMobileSession(sessionToken ?? "", { secret: this.deps.sessionSecret });
      if (claims.tenantId === this.deps.tenantId) {
        await this.deps.sessionStore.revoke(claims.tenantId, claims.jti, new Date(this.clock()));
      }
    } catch {
      // Sem oráculo: logout de token inválido é indistinguível do logout bem-sucedido (idempotente por contrato).
    }
    return { kind: "revoked" };
  }

  // O aceite do aviso de localização está vigente ⇔ versão igual à vigente E timestamp presente.
  private isLocationNoticeRequired(credential: AuthorityCredential): boolean {
    return (
      credential.locationNoticeVersion !== AUTHORITY_LOCATION_NOTICE_VERSION ||
      credential.locationNoticeAcceptedAt === null
    );
  }

  // 1 linha no PortalAccessLog por tentativa (I10). Só ip_hash + ua truncada + fingerprint HMAC do username — NUNCA
  // username cru, senha, hash, contador, credentialId ou jti.
  private async log(
    action: "CHALLENGE_ISSUED" | "LOGIN",
    outcome: PortalOutcome,
    ctx: { ip: string; ua?: string; credKey?: string },
  ): Promise<void> {
    const entry: AppendPortalAccessLogInput = {
      tenantId: this.deps.tenantId,
      portal: "AUTHORITY",
      action,
      outcome,
      queryFingerprint: ctx.credKey,
      ipHash: ctx.ip,
      userAgent: ctx.ua,
      occurredAt: new Date(),
    };
    await this.deps.accessLog.append(entry);
  }

  // Piso de latência CONSTANTE em todos os desfechos → nenhuma via é oráculo de timing.
  private async settle<T>(startMs: number, result: T): Promise<T> {
    const elapsed = this.clock() - startMs;
    if (elapsed < this.deps.minLatencyMs) {
      await sleep(this.deps.minLatencyMs - elapsed);
    }
    return result;
  }
}

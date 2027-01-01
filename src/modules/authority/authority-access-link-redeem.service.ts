import { env } from "../../config/env.js";
import { hashOpaqueValue } from "../auth/services/account-security.crypto.js";
import {
  AntiAbuse,
  AUTHORITY_ANTI_ABUSE_DEFAULTS,
  createPrismaPortalAccessLogRepository,
  credentialRateKey,
  InMemoryPortalAccessLogRepository,
  ipHash,
  normalizeUsername,
  type PortalAccessLogRepository,
  type PortalOutcome,
} from "../portal-shared/index.js";
import {
  InMemoryAuthorityAccessLinkRepository,
  PrismaAuthorityAccessLinkRepository,
  type AuthorityAccessLinkRepository,
} from "./authority-access-link.repository.js";
import { getMemoryAuthorityCredentialRepository } from "./authority-credential.repository.js";
import { AUTHORITY_SCRYPT_PARAMS, hashPassword, type ScryptParams } from "./authority-password.js";

export type AuthorityAccessLinkRedeemDeps = {
  readonly tenantId: string; // do deploy (PORTAL_TENANT_ID), nunca do corpo
  readonly links: AuthorityAccessLinkRepository;
  readonly accessLog: PortalAccessLogRepository;
  readonly antiAbuse: AntiAbuse;
  readonly logSecret: string;
  readonly scryptParams?: ScryptParams;
  readonly hashPassword?: typeof hashPassword;
  readonly now?: () => number;
};

export type RedeemResult = { readonly kind: "redeemed" | "invalid_link" | "invalid_password" | "rate_limited" };

// B-CRED-AUTORIDADE-LINK — lado do PORTAL: troca o link pela senha que o próprio agente escolheu. Link inexistente,
// vencido, usado, revogado, de credencial fora de ACTIVE ou de outra organização dão a MESMA resposta.
export class AuthorityAccessLinkRedeemService {
  constructor(private readonly deps: AuthorityAccessLinkRedeemDeps) {}

  async redeem(input: { readonly token: unknown; readonly password: unknown; readonly ip: string; readonly userAgent?: string }): Promise<RedeemResult> {
    const { deps } = this;
    const nowMs = (deps.now ?? Date.now)();
    const ip = ipHash(deps.logSecret, input.ip);
    if (deps.antiAbuse.checkReadRate("anon", ip, nowMs).limited) return { kind: "rate_limited" };
    const { token, password } = input;
    // A regra da senha vem antes do link: a resposta não conta se o link existe.
    if (typeof password !== "string" || password.length < 10 || password.length > 200) return { kind: "invalid_password" };

    const tokenHash = hashOpaqueValue(typeof token === "string" ? token : "");
    if (!await deps.links.isLive(deps.tenantId, tokenHash)) {
      await this.log("CREDENTIAL_INVALID", ip, input.userAgent, undefined);
      return { kind: "invalid_link" };
    }
    // Cheap preflight only: redeem still revalidates atomically after deriving, outside the transaction.
    const passwordHash = await (deps.hashPassword ?? hashPassword)(password, deps.scryptParams ?? AUTHORITY_SCRYPT_PARAMS);
    const result = await deps.links.redeem({
      tenantId: deps.tenantId,
      tokenHash,
      passwordHash,
      isForbiddenFor: (username) => normalizeUsername(password) === username,
    });
    const credKey = result.kind === "redeemed" ? credentialRateKey(deps.logSecret, result.username) : undefined;
    await this.log(result.kind === "redeemed" ? "AUTHORIZED" : "CREDENTIAL_INVALID", ip, input.userAgent, credKey);
    if (result.kind === "redeemed") return { kind: "redeemed" };
    return { kind: result.kind === "forbidden_password" ? "invalid_password" : "invalid_link" };
  }

  private log(outcome: PortalOutcome, ip: string, userAgent: string | undefined, credKey: string | undefined): Promise<void> {
    return this.deps.accessLog.append({
      tenantId: this.deps.tenantId,
      portal: "AUTHORITY",
      action: "ACCESS_LINK_REDEEMED",
      outcome,
      queryFingerprint: credKey,
      ipHash: ip,
      userAgent: userAgent?.slice(0, 200),
      occurredAt: new Date(),
    });
  }
}

let singleton: Promise<AuthorityAccessLinkRedeemService> | undefined;

export function createDefaultAuthorityAccessLinkRedeemService(): Promise<AuthorityAccessLinkRedeemService> {
  singleton ??= (async () => {
    const persisted = env.CORE_SAAS_PERSISTENCE === "prisma";
    return new AuthorityAccessLinkRedeemService({
      tenantId: env.PORTAL_TENANT_ID,
      links: persisted
        ? new PrismaAuthorityAccessLinkRepository((await import("../../database/prisma.js")).prisma)
        : new InMemoryAuthorityAccessLinkRepository(getMemoryAuthorityCredentialRepository()),
      accessLog: persisted ? await createPrismaPortalAccessLogRepository() : new InMemoryPortalAccessLogRepository(),
      antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
      logSecret: env.PORTAL_LOG_SECRET,
    });
  })();
  return singleton;
}

export function resetAuthorityAccessLinkRedeemRuntimeForTests(): void {
  singleton = undefined;
}

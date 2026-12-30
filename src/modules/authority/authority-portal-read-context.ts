import {
  AntiAbuse,
  ipHash,
  sessionRateKey,
  type AppendPortalAccessLogInput,
  type PortalAccessLogRepository,
  type PortalAction,
  type PortalOutcome,
} from "../portal-shared/index.js";
import { resolveAuthoritySession } from "./authority-portal.session.js";
import type { AuthorityPortalQueueCredentialReader, PortalProcessScope } from "./authority-portal-queue.repository.js";

// B-LEG-M13-05 — contexto de leitura COMPARTILHADO do portal da autoridade (a fatia 05a reaproveita o
// isolamento das filas B-LEG-M09-02 §5.2, sem duplicar a fronteira): sessão JWE authority a CADA requisição;
// credencial ACTIVE por-requisição (suspendeu/revogou ⇒ para de ler na próxima leitura); escopo = unidade da
// credencial + descendentes (SEM unidade ⇒ VAZIO, fail-closed); 401 uniforme sem oráculo; anti-abuso por
// sessão+IP; log com allowlist (credKey/ipHash/outcome — nunca placa/unitId/PII).

export type AuthorityReadContext = {
  readonly credentialId: string;
  readonly ip: string;
  readonly ua?: string;
  readonly credKey: string;
  readonly unitIds: readonly string[]; // VAZIO = credencial sem unidade (fail-closed; lê mas não vê nada)
  readonly canUploadPhotos?: boolean; // ausente = não pode
};

export type AuthorityReadDenial =
  | { readonly kind: "session_invalid" }
  | { readonly kind: "rate_limited" };

export type AuthorityReadResult = AuthorityReadContext | AuthorityReadDenial;

export type AuthorityPortalReadContextRequest = {
  readonly authorization?: string;
  readonly ip: string;
  readonly userAgent?: string;
};

export type AuthorityPortalReadContextDeps = {
  readonly tenantId: string; // binding de deploy (PORTAL_TENANT_ID) — NUNCA do corpo/query
  readonly credentials: AuthorityPortalQueueCredentialReader;
  readonly units: { descendantUnitIds(tenantId: string, rootId: string): Promise<readonly string[]> };
  readonly accessLog: PortalAccessLogRepository;
  readonly antiAbuse: AntiAbuse;
  readonly logSecret: string;
  readonly sessionSecret: string;
  readonly now?: () => number;
};

export type AuthorityCurrentProcessAccess = (
  processId: string,
  authorityUnitId: string | null | undefined,
) => Promise<boolean>;

export function resolveAuthorityUnitIds(
  units: AuthorityPortalReadContextDeps["units"],
  tenantId: string,
  authorityUnitId: string | null | undefined,
): Promise<readonly string[]> {
  return authorityUnitId ? units.descendantUnitIds(tenantId, authorityUnitId) : Promise.resolve([]);
}

export function createAuthorityCurrentProcessAccess(
  tenantId: string,
  units: AuthorityPortalReadContextDeps["units"],
  queue: { hasProcessInScope(input: PortalProcessScope): Promise<boolean> },
): AuthorityCurrentProcessAccess {
  return async (processId, authorityUnitId) => {
    const unitIds = await resolveAuthorityUnitIds(units, tenantId, authorityUnitId);
    return unitIds.length > 0 && queue.hasProcessInScope({ tenantId, unitIds, processId });
  };
}

export class AuthorityPortalReadContextResolver {
  private readonly clock: () => number;

  constructor(private readonly deps: AuthorityPortalReadContextDeps) {
    this.clock = deps.now ?? (() => Date.now());
  }

  // Autorização por-requisição (extraída de authority-portal-queue.service.ts): sessão JWE → rate-limit →
  // credencial ACTIVE → escopo (unidade + descendentes). Sessão inválida/credencial não-ACTIVE ⇒ 401 UNIFORME.
  async resolve(
    request: AuthorityPortalReadContextRequest,
    action: PortalAction,
  ): Promise<AuthorityReadResult> {
    const ip = ipHash(this.deps.logSecret, request.ip);
    const ua = request.userAgent?.slice(0, 200);
    const session = await resolveAuthoritySession(request.authorization, this.deps.sessionSecret);
    if (!session) {
      if (this.deps.antiAbuse.checkReadRate("anon", ip, this.clock()).limited) return { kind: "rate_limited" };
      await this.deps.accessLog.append({
        tenantId: this.deps.tenantId,
        portal: "AUTHORITY",
        action,
        outcome: "SESSION_INVALID",
        ipHash: ip,
        userAgent: ua,
        occurredAt: new Date(),
      });
      return { kind: "session_invalid" };
    }
    const credKey = sessionRateKey(this.deps.logSecret, session.credentialId);
    if (this.deps.antiAbuse.checkReadRate(credKey, ip, this.clock()).limited) {
      await this.log(action, "RATE_LIMITED", { credentialId: session.credentialId, ip, ua, credKey, unitIds: [] });
      return { kind: "rate_limited" };
    }
    const credential = await this.deps.credentials.findById(this.deps.tenantId, session.credentialId);
    if (!credential || credential.status !== "ACTIVE") {
      await this.log(action, "SESSION_INVALID", { credentialId: session.credentialId, ip, ua, credKey, unitIds: [] });
      return { kind: "session_invalid" };
    }
    // Escopo: SEM unidade ⇒ VAZIO (fail-closed — nunca a organização inteira). Raiz inexistente (ex.: unidade
    // de outro tenant — RLS/FK a tornam invisível) ⇒ descendantUnitIds devolve vazio pelo mesmo motivo.
    const unitIds = await resolveAuthorityUnitIds(this.deps.units, this.deps.tenantId, credential.authorityUnitId);
    return { credentialId: session.credentialId, ip, ua, credKey, unitIds, canUploadPhotos: credential.canUploadPhotos === true };
  }

  // Allowlist do log (mesma §2.8/T-015): credKey (HMAC) + ipHash + outcome. NUNCA placa, unitId, processId,
  // tenant_id externo, PII, reference/note, base64 ou storage key.
  async log(action: PortalAction, outcome: PortalOutcome, ctx: AuthorityReadContext): Promise<void> {
    await this.deps.accessLog.append(this.logEntry(action, outcome, ctx));
  }

  logEntry(action: PortalAction, outcome: PortalOutcome, ctx: AuthorityReadContext): AppendPortalAccessLogInput {
    return {
      tenantId: this.deps.tenantId,
      portal: "AUTHORITY",
      action,
      outcome,
      queryFingerprint: ctx.credKey,
      ipHash: ctx.ip,
      userAgent: ctx.ua,
      occurredAt: new Date(),
    };
  }
}
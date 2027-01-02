import { isMockMode, readFrontendEnv } from "../../config/env";
import { mockTenantContexts } from "../../mocks/auth/context";
import {
  resolveFrontendPermissions,
  resolveFrontendPermissionsFromBackend,
  resolveFrontendRoles,
} from "../auth/auth.adapter";
import { getStoredAuthSession, getStoredToken, setStoredAuthSession } from "../auth/auth.storage";
import type { AuthSession } from "../auth/types";
import { readPersonalData } from "../personal-data/personal-data";
import { readSecondFactorChallenge, SecondFactorChallengeError } from "../auth/auth.adapter";
import { accessProfileName } from "./access-profile-name";
import type { TenantContext } from "./types";

type MeTenantsMembership = {
  readonly tenant: { readonly id: string; readonly name: string; readonly status: string };
  readonly user: { readonly id: string; readonly roles: readonly string[]; readonly status: string };
};

type ActiveTenantResponse = {
  readonly data: {
    readonly access_token?: string;
    readonly accessToken?: string;
    readonly refresh_token?: string;
    readonly refreshToken?: string;
    readonly token_type?: "Bearer";
    readonly tokenType?: "Bearer";
    readonly expires_in?: number;
    readonly expiresIn?: number;
    readonly refresh_expires_at?: string;
    readonly refreshExpiresAt?: string;
    readonly session_id?: string;
    readonly sessionId?: string;
    readonly tenant: { readonly id: string; readonly name: string };
    readonly user: { readonly id: string; readonly name: string; readonly email: string };
    readonly roles: readonly string[];
    readonly permissions: readonly string[];
  };
};

// "forbidden" = o servidor recusou (401/403); "fallback" = falhou por outro motivo e só resta a organização da sessão.
export type AvailableContexts = { readonly contexts: TenantContext[]; readonly source: "api" | "fallback" | "forbidden" };

export async function listAvailableContexts(): Promise<TenantContext[]> {
  return (await loadAvailableContexts()).contexts;
}

export async function loadAvailableContexts(): Promise<AvailableContexts> {
  await new Promise((resolve) => window.setTimeout(resolve, 250));

  if (isMockMode()) {
    return { contexts: mockTenantContexts, source: "api" };
  }

  const token = getStoredToken();

  if (!token) {
    return { contexts: [], source: "api" };
  }

  const response = await fetch(`${apiBaseUrl()}/me/tenants`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!response.ok) {
    const source = response.status === 401 || response.status === 403 ? "forbidden" : "fallback";
    const session = getStoredAuthSession();
    if (!session?.tenant) return { contexts: [], source };
    return { contexts: [sessionToContext(session)], source };
  }

  const payload = (await response.json()) as { data: MeTenantsMembership[] };

  return { contexts: payload.data.map(membershipToContext), source: "api" };
}

export async function switchTenantContext(tenantId: string): Promise<AuthSession> {
  const token = getStoredToken();
  const currentSession = getStoredAuthSession();

  if (!token || !currentSession) {
    throw new Error("Sessão não encontrada. Faça login novamente.");
  }

  const response = await fetch(`${apiBaseUrl()}/auth/active-tenant`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ tenantId }),
  });

  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: { code?: string; message?: string; challenge_token?: string; challenge_expires_in?: number; methods?: readonly ("totp" | "recovery_code")[]; challenge_origin?: string } } | null;
    const challenge = readSecondFactorChallenge(body?.error);
    if (response.status === 401 && challenge) throw new SecondFactorChallengeError(challenge);
    throw new Error(body?.error?.message ?? "Não foi possível trocar de tenant.");
  }

  const payload = (await response.json()) as ActiveTenantResponse;
  const d = payload.data;

  const accessToken = d.accessToken ?? d.access_token;
  const refreshToken = d.refreshToken ?? d.refresh_token;
  const tokenType = d.tokenType ?? d.token_type;
  const expiresIn = d.expiresIn ?? d.expires_in;
  const refreshExpiresAt = d.refreshExpiresAt ?? d.refresh_expires_at;
  const sessionId = d.sessionId ?? d.session_id;

  if (!accessToken || tokenType !== "Bearer" || typeof expiresIn !== "number") {
    throw new Error("Resposta de autenticação inválida.");
  }

  const backendRoles = [...d.roles];
  const permissions = resolveFrontendPermissionsFromBackend(d.permissions);
  // B-USERS-ACESSO-SEG (Emenda 6, item 2; E6-R01) — a marca do par de DESTINO (F2 do backend): restrita SÓ com `true`;
  // sem o campo ou com `false`, sessão normal (a falha fechada `!== false` é só do login, RQ-1). A sessão restrita não
  // conta como autenticada (`AuthProvider`), e a seleção de organização leva à troca de senha pelo login.
  const mustChangePassword = (d as { readonly must_change_password?: unknown }).must_change_password === true;

  const nextSession: AuthSession = {
    ...currentSession,
    accessToken,
    refreshToken: refreshToken ?? currentSession.refreshToken,
    tokenType: "Bearer",
    expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    refreshExpiresAt: refreshExpiresAt ?? currentSession.refreshExpiresAt,
    sessionId: sessionId ?? currentSession.sessionId,
    tenant: { id: d.tenant.id, name: d.tenant.name },
    user: {
      ...currentSession.user,
      id: d.user.id,
      name: d.user.name,
      email: d.user.email,
      backendRoles,
      roles: resolveFrontendRoles(backendRoles),
      permissions,
    },
    mustChangePassword,
    // A pendência é do cadastro na organização de destino.
    personalData: readPersonalData((d as { readonly personalData?: unknown }).personalData),
  };

  setStoredAuthSession(nextSession);

  return nextSession;
}

function membershipToContext(m: MeTenantsMembership): TenantContext {
  const backendRoles = [...m.user.roles];
  const permissions = resolveFrontendPermissions(backendRoles);
  const roles = resolveFrontendRoles(backendRoles);

  return {
    tenantId: m.tenant.id,
    tenantName: m.tenant.name,
    tenantStatus: m.tenant.status === "active" ? "active" : "blocked",
    branchId: m.tenant.id,
    branchName: m.tenant.name,
    role: roles[0] ?? "Operador Logistico",
    roleName: accessProfileName(backendRoles),
    permissions,
    enabledModules: resolveEnabledModules(permissions),
    scope: "tenant",
  };
}

function sessionToContext(session: AuthSession): TenantContext {
  return {
    tenantId: session.tenant!.id,
    tenantName: session.tenant!.name,
    tenantStatus: "active",
    branchId: session.tenant!.id,
    branchName: session.tenant!.name,
    role: session.user.roles[0] ?? "Operador Logistico",
    roleName: accessProfileName(session.user.backendRoles ?? []),
    permissions: session.user.permissions,
    enabledModules: resolveEnabledModules(session.user.permissions),
    scope: "tenant",
  };
}

function resolveEnabledModules(permissions: readonly string[]): string[] {
  const modules = new Set(["dashboard"]);

  if (permissions.some((p) => p.startsWith("os.") || p.startsWith("work_orders:") || p.startsWith("work-orders:"))) {
    modules.add("work-orders");
  }

  if (permissions.includes("logistics:dispatch")) {
    modules.add("logistics");
  }

  if (permissions.some((p) => p.startsWith("users:"))) {
    modules.add("users");
  }

  if (permissions.includes("tenant:manage")) {
    modules.add("tenant-admin");
  }

  if (permissions.some((p) => p.startsWith("tenant_checklists:") || p.startsWith("checklist_runs:"))) {
    modules.add("tenant_checklist");
  }

  if (permissions.some((p) => p.startsWith("field_location:") || p.startsWith("field_operator:") || p.startsWith("field_dispatch:"))) {
    modules.add("field_operations");
  }

  if (permissions.includes("notifications:read")) {
    modules.add("notifications");
  }

  return [...modules];
}

function apiBaseUrl(): string {
  return readFrontendEnv("VITE_API_BASE_URL", "/api/v1");
}

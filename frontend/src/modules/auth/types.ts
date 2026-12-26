export type UserRole =
  | "Super Admin"
  | "Administrador"
  | "Gestor Operacional"
  | "Operador Logistico"
  | "Operação de Campo"
  | "Supervisor"
  | "Financeiro"
  // B-SAN3-04a (item 38, P-026) — o papel inventory ganha rótulo próprio; antes caía em null e o usuário só-Estoque
  // recebia o menu do gestor (24 de 28 itens negados pelo backend).
  | "Estoque"
  | "Auditor";

import type { PersonalDataPending } from "../personal-data/personal-data";

export type AuthUser = {
  id: string;
  name: string;
  email: string;
  cognitoSubject: string;
  roles: UserRole[];
  backendRoles?: string[];
  permissions: string[];
  status: "active" | "inactive";
};

export type AuthTenant = {
  id: string;
  name: string;
};

export type AuthSession = {
  user: AuthUser;
  accessToken: string;
  refreshToken?: string;
  tokenType: "Bearer";
  expiresAt: string;
  refreshExpiresAt?: string;
  sessionId?: string;
  tenant?: AuthTenant;
  provider: "cognito-compatible" | "local-jwt" | "mock";
  // B-USERS-ACESSO-SEG (T1, RQ-1) — sessão RESTRITA da senha provisória: só troca a senha. Restrita SÓ com `true`;
  // ausente (sessão guardada pelo código anterior, de teste ou do modo simulado) é sessão inteira. A falha fechada
  // (ausente ou diferente de `false` vira restrita) mora só no mapeamento da resposta do login (`auth.adapter.ts`).
  mustChangePassword?: boolean;
  // B-CADASTROS-COMPLETOS F11a — dados pessoais que faltam (quem veio do sistema antigo). `null`/ausente: nada falta.
  personalData?: PersonalDataPending | null;
};

export type AuthTokenUpdate = {
  accessToken: string;
  tokenType: "Bearer";
  expiresAt: string;
  refreshToken?: string;
  refreshExpiresAt?: string;
  sessionId?: string;
};

export type LoginCredentials = {
  tenantId: string;
  email: string;
  password: string;
};

export type SecondFactorPurpose = "verify" | "enroll";

export type SecondFactorChallenge = {
  challengeToken: string;
  purpose: SecondFactorPurpose;
  expiresIn: number;
  methods: readonly ("totp" | "recovery_code")[];
  // B-SEG-2FA-PASSE (F1) — `tenant_switch` vem de uma sessão já aberta: o cadastro forçado pede a senha.
  origin?: "login" | "tenant_switch";
};

export type SecondFactorEnrollment = {
  secret: string;
  otpauthUri: string;
};

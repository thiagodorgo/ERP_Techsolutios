import { useCallback, useEffect, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";

import { PATIOSUL_LOGO_ALT, PATIOSUL_LOGO_LOGIN_ESCURO, PATIOSUL_NOME } from "../brand/patiosul";
import { PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../components/patterns";
import { Skeleton } from "../components/ui";
import { resolveStartRoute } from "../modules/account/start-page";
import { loadAvailableContexts, switchTenantContext, type AvailableContexts } from "../modules/context/repository";
import { SecondFactorChallengeError } from "../modules/auth/auth.adapter";
import { holdSecondFactorChallenge } from "../modules/auth/auth.service";
import { resolveContextLandingRoute } from "../modules/context/landing-route";
import type { TenantContext } from "../modules/context/types";
import { useAuth } from "../providers/AuthProvider";
import { useTenantContext } from "../providers/TenantProvider";

// Seleção de organização (web) · alvo: docs/claude-code-handoff/Login.dc.html
// (login + seleção de organização). Sem termo técnico "tenant" na UI (§3/§11).

function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "OR";
}

export function ContextSelectionPage() {
  const navigate = useNavigate();
  const { isAuthenticated, isLoading, session } = useAuth();
  const { setActiveContext, clearContext } = useTenantContext();
  // null = ainda carregando; "error" = não deu para listar.
  const [available, setAvailable] = useState<AvailableContexts | "error" | null>(null);
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [activating, setActivating] = useState<string | null>(null);
  const [activateError, setActivateError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await loadAvailableContexts();
      setAvailable(result);
      if (result.source === "api") setLoadedAt(new Date().toISOString());
    } catch {
      setAvailable("error");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, session]);

  const loading = available === null;
  const listed = available !== null && available !== "error" ? available : null;
  const forbidden = listed?.source === "forbidden";
  const contexts = listed && !forbidden ? listed.contexts : [];
  const failed = available === "error" || (listed?.source === "fallback" && contexts.length === 0);

  if (isLoading) return null;
  if (!isAuthenticated) return <Navigate to="/login" replace />;

  async function handleActivate(context: TenantContext) {
    if (context.tenantStatus === "blocked") return;
    setActivateError(null);
    setActivating(context.tenantId);
    try {
      const nextSession = context.tenantId !== session?.tenant?.id
        ? await switchTenantContext(context.tenantId)
        : session;
      if (!nextSession) {
        throw new Error("Sessão não encontrada. Faça login novamente.");
      }

      const permissions = nextSession.user.permissions;
      const landing = resolveContextLandingRoute(permissions);
      if (!landing) {
        // A sessão já é a da organização escolhida: a anterior não pode continuar guardada como a da tela.
        clearContext(); // SEM-TELA
        throw new Error("Seu perfil não possui telas associadas.");
      }
      // A tela inicial escolhida em Minhas configurações; sem escolha (ou sem acesso a ela), a mais indicada.
      const start = await resolveStartRoute(
        { token: nextSession.accessToken, tenantId: context.tenantId },
        nextSession.user,
        landing,
      );
      setActiveContext({ ...context, permissions });
      navigate(start);
    } catch (err) {
      if (err instanceof SecondFactorChallengeError) {
        holdSecondFactorChallenge(err.challenge);
        navigate("/login", { state: { segundoFator: true } });
        return;
      }
      setActivateError(err instanceof Error ? err.message : "Não foi possível acessar a organização.");
      setActivating(null);
    }
  }

  return (
    <main style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: "40px 24px", background: "var(--surface-page)", fontFamily: "Inter, system-ui, -apple-system, 'Segoe UI', sans-serif" }}>
      <div style={{ width: "100%", maxWidth: 520 }}>
        {/* marca */}
        <div style={{ display: "flex", justifyContent: "center", marginBottom: 28 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            {/* B-MARCA-LOGIN-SIDEBAR (fatia L): só o nome e o logo da marca Pátio Sul ERP; o logo de letras pretas no fundo claro. */}
            <img src={PATIOSUL_LOGO_LOGIN_ESCURO} width={709} height={258} alt={PATIOSUL_LOGO_ALT} style={{ display: "block", height: 44, width: "auto", flexShrink: 0, mixBlendMode: "multiply" }} />
            <div style={{ display: "flex", flexDirection: "column" }}>
              <div style={{ fontSize: 22, fontWeight: 800, color: "var(--text-primary)", letterSpacing: "-.3px" }}>{PATIOSUL_NOME}</div>
              <div style={{ fontSize: 13, fontWeight: 500, color: "var(--text-secondary)", marginTop: 2 }}>Plataforma de operações de campo</div>
            </div>
          </div>
        </div>

        <div style={{ background: "var(--surface-panel)", border: "1px solid var(--border-subtle)", borderRadius: 16, padding: 32, boxShadow: "0 4px 24px rgba(0,0,0,.06)" }}>
          <PageHeader kicker="Acesso" title="Selecione a organização" subtitle={`${session?.user.name ?? ""}${session?.user.email ? ` · ${session.user.email}` : ""}`} />

          {activateError ? (
            <div style={{ display: "flex", alignItems: "center", gap: 9, padding: "11px 14px", borderRadius: 10, background: "var(--ps-perigo-fundo)", border: "1px solid var(--ps-perigo-borda)", marginBottom: 16 }}>
              <span style={{ width: 7, height: 7, borderRadius: "50%", background: "var(--ps-perigo)", flexShrink: 0 }} />
              <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ps-perigo)" }}>{activateError}</span>
            </div>
          ) : null}

          {loading ? <Skeleton lines={4} /> : null}

          {forbidden ? (
            <StatePanel tone="forbidden" embedded title="Acesso não permitido" detail="Não foi possível confirmar o seu acesso. Saia e entre de novo, ou fale com o administrador." />
          ) : null}

          {failed ? (
            <StatePanel
              tone="error"
              embedded
              title="Não foi possível carregar as organizações"
              detail="Verifique a conexão e tente de novo."
              actions={<StatePanelAction label="Tentar de novo" onClick={() => { setAvailable(null); void load(); }} />}
            />
          ) : null}

          {listed?.source === "fallback" && contexts.length > 0 ? <StaleDataBanner lastUpdatedAt={loadedAt} onRetry={() => void load()} /> : null}

          {listed?.source === "api" && contexts.length === 0 ? (
            <StatePanel tone="empty" embedded title="Nenhuma organização liberada" detail="Nenhuma organização liberada. Solicite acesso ao administrador." />
          ) : null}

          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {contexts.map((context) => {
              const blocked = context.tenantStatus === "blocked";
              const busy = activating === context.tenantId;
              return (
                <button
                  key={`${context.tenantId}-${context.branchId}-${context.role}`}
                  type="button"
                  disabled={blocked || activating !== null}
                  onClick={() => void handleActivate(context)}
                  style={{
                    display: "flex", alignItems: "center", gap: 14, width: "100%", textAlign: "left",
                    padding: 16, borderRadius: 12, border: "1px solid var(--border-subtle)", background: blocked ? "var(--surface-panel-muted)" : "var(--surface-panel)",
                    cursor: blocked ? "not-allowed" : "pointer", opacity: blocked ? 0.72 : 1, fontFamily: "inherit",
                  }}
                >
                  <div style={{ width: 44, height: 44, borderRadius: 11, background: "var(--surface-panel-muted)", color: "var(--color-status-info)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 14, fontWeight: 800, flexShrink: 0 }}>
                    {initials(context.tenantName)}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 3 }}>
                      <span style={{ fontSize: 15, fontWeight: 800, color: "var(--text-primary)" }}>{context.tenantName}</span>
                      <span style={{ fontSize: 10.5, fontWeight: 700, padding: "2px 8px", borderRadius: 99, background: blocked ? "var(--ps-perigo-fundo)" : "var(--ps-ok-fundo)", color: blocked ? "var(--ps-perigo)" : "var(--ps-ok)" }}>
                        {blocked ? "Bloqueada" : "Ativa"}
                      </span>
                    </div>
                    <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>{context.branchName} · {context.role}</div>
                  </div>
                  <span style={{ fontSize: 13, fontWeight: 700, color: blocked ? "var(--text-muted)" : "var(--color-status-info)", whiteSpace: "nowrap", flexShrink: 0 }}>
                    {busy ? "Acessando…" : blocked ? "Indisponível" : "Acessar →"}
                  </span>
                </button>
              );
            })}
          </div>

          <div style={{ marginTop: 20, paddingTop: 16, borderTop: "1px solid var(--border-subtle)", display: "flex", alignItems: "flex-start", gap: 9 }}>
            <span style={{ width: 7, height: 7, borderRadius: "50%", background: "var(--text-muted)", flexShrink: 0, marginTop: 5 }} />
            <span style={{ fontSize: 11.5, color: "var(--text-muted)", lineHeight: 1.45 }}>
              O acesso e as permissões são definidos pelo seu perfil na organização. A troca de organização é registrada para auditoria.
            </span>
          </div>
        </div>
      </div>
    </main>
  );
}

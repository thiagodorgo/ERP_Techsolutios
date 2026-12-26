// B-CADASTROS-COMPLETOS F11a (tela) — o ponto único que abre a janela dos dados pessoais, em qualquer tela logada.
// A pendência vem da entrada (`personalData`) e de `GET /me`; o bloqueio depois do prazo é do servidor.
import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { isMockMode } from "../../config/env";
import { applyIssuedSession } from "../auth/auth.adapter";
import { getStoredAuthSession, personalDataRestrictedEvent, setStoredAuthSession } from "../auth/auth.storage";
import { PersonalDataDialog } from "./components/PersonalDataDialog";
import { PersonalDataDone } from "./components/PersonalDataDone";
import { PERSONAL_FIELDS, type PersonalDataPending, type PersonalValues } from "./personal-data";
import { describeFailure, type PersonalFailure } from "./personal-data.errors";
import { getMyPersonalData, patchPersonalData } from "./personal-data.service";

/** Telas de entrada e de link por e-mail: a janela não cobre. */
const PUBLIC_PATHS = ["/login", "/change-password", "/accept-invitation", "/reset-password"];

function storePending(pending: PersonalDataPending | null): void {
  const current = getStoredAuthSession();
  if (current) setStoredAuthSession({ ...current, personalData: pending });
}

export function PersonalDataGate() {
  const { session, signOut } = useAuth();
  const { activeContext, setActiveContext, clearContext } = useTenantContext();
  const location = useLocation();
  const navigate = useNavigate();
  const [done, setDone] = useState<{ newEmail: string | null } | null>(null);

  const restrictedByPassword = session?.mustChangePassword === true;
  const pending = session && !restrictedByPassword ? session.personalData ?? null : null;
  const person = session ? `${session.user.id}|${session.tenant?.id ?? ""}` : "";
  const waiting = !!pending && !pending.bloqueado;
  const deadline = waiting ? pending.prazoEm : null;

  // O servidor recusou uma tela porque o prazo passou.
  useEffect(() => {
    const block = () => {
      const current = getStoredAuthSession();
      if (!current || current.personalData?.bloqueado) return;
      storePending({
        falta: current.personalData?.falta ?? PERSONAL_FIELDS,
        prazoEm: current.personalData?.prazoEm ?? null,
        bloqueado: true,
      });
    };
    window.addEventListener(personalDataRestrictedEvent, block);
    return () => window.removeEventListener(personalDataRestrictedEvent, block);
  }, []);

  // Só pergunta ao servidor quando a sessão já diz que há pendência: ao abrir e quando o prazo chega.
  useEffect(() => {
    if (!waiting || isMockMode()) return undefined;
    let stale = false;
    const check = () => {
      void getMyPersonalData()
        .then((next) => {
          if (stale) return;
          const current = getStoredAuthSession()?.personalData;
          storePending(next ? { ...next, adiado: current?.adiado } : null);
        })
        // Sem resposta a tela fica como está; o bloqueio chega pela recusa do servidor.
        .catch(() => undefined);
    };
    check();
    const left = deadline ? Date.parse(deadline) - Date.now() : 0;
    const timer = left > 0 ? window.setTimeout(check, left + 1000) : undefined;
    return () => {
      stale = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [person, waiting, deadline]);

  if (!session || restrictedByPassword || PUBLIC_PATHS.includes(location.pathname)) return null;
  if (done) return <PersonalDataDone newEmail={done.newEmail} onClose={() => setDone(null)} />;
  if (!pending || (pending.adiado && !pending.bloqueado)) return null;

  const initial: PersonalValues = { name: session.user.name, email: session.user.email };

  async function submit(patch: PersonalValues): Promise<PersonalFailure | null> {
    const emailChanged = !!patch.email && patch.email.toLowerCase() !== session!.user.email.toLowerCase();
    try {
      const saved = await patchPersonalData(patch);
      const current = getStoredAuthSession();
      if (!current) return null;
      const user = { ...current.user, name: patch.name ?? current.user.name, email: patch.email?.toLowerCase() ?? current.user.email };
      if (!saved.completed) {
        setStoredAuthSession({ ...current, user, personalData: saved.pending });
        return null;
      }
      // Aviso e sessão nova no mesmo passo: a janela troca de "preencher" para "pronto" sem piscar.
      setDone({ newEmail: emailChanged ? user.email : null });
      const next = saved.session ? applyIssuedSession({ ...current, user }, saved.session) : { ...current, user };
      setStoredAuthSession({ ...next, personalData: null });
      // A organização escolhida antes pode ter sido gravada sem as permissões (sessão restrita): elas voltam agora.
      if (saved.session && activeContext && activeContext.tenantId === next.tenant?.id) {
        setActiveContext({ ...activeContext, permissions: next.user.permissions, role: next.user.roles[0] ?? activeContext.role });
      }
      return null;
    } catch (error) {
      return describeFailure(error, { emailChanged });
    }
  }

  return (
    <PersonalDataDialog
      key={person}
      pending={pending}
      initial={initial}
      onSubmit={submit}
      onDefer={() => storePending({ ...pending, adiado: true })}
      onSignOut={() => {
        clearContext();
        signOut();
        navigate("/login", { replace: true });
      }}
    />
  );
}

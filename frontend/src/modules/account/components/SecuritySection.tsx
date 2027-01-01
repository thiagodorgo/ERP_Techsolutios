// B-CONFIGURACOES-USUARIO — "Segurança": senha, segundo fator, aparelhos conectados e últimos acessos da própria pessoa.
// Cada linha de aparelho tem uma altura e abre o detalhe logo abaixo (um por vez). Toda ação sensível pede confirmação.
import { Check, ChevronDown, KeyRound, LogOut, Monitor, ShieldCheck, Smartphone, TriangleAlert } from "lucide-react";
import { Fragment, useState } from "react";
import { useNavigate } from "react-router-dom";

import { StatusPill } from "../../../components/patterns";
import { ApiError } from "../../../services/api/client";
import { PASSWORD_CHANGE_SESSION_WARNING } from "../../auth/auth.adapter";
import { ACCOUNT_PATH, PLATFORM_ACCOUNT_PATH } from "../account.labels";
import {
  getAccountSecurity,
  getAccountSessions,
  revokeAccountSession,
  revokeOtherAccountSessions,
  type AccountContext,
  type AccountDevice,
} from "../account.service";
import { useBlock } from "../useBlock";
import { AccountDialog } from "./AccountDialog";
import { BlockState } from "./BlockState";
import { RecoveryCodesDialog } from "./RecoveryCodesDialog";
import { SecondFactorDialog } from "./SecondFactorDialog";

export function formatMoment(value: string): string {
  return new Date(value).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

const deviceIcon = (label: string) => (/android|iphone|ipad|ios|celular|aplicativo/i.test(label) ? Smartphone : Monitor);

type Pending = { readonly kind: "password" } | { readonly kind: "others" } | { readonly kind: "one"; readonly device: AccountDevice } | { readonly kind: "activate" } | { readonly kind: "recovery" };

export function SecuritySection({ context, scope }: { readonly context: AccountContext; readonly scope: "tenant" | "platform" }) {
  const navigate = useNavigate();
  const security = useBlock(context, getAccountSecurity);
  const sessions = useBlock(context, getAccountSessions);
  const [pending, setPending] = useState<Pending | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const ask = (next: Pending) => {
    setError(null);
    setNotice(null);
    setPending(next);
  };
  const close = () => {
    if (!busy) setPending(null);
  };

  async function revoke(action: () => Promise<void>, done: string) {
    setBusy(true);
    setError(null);
    try {
      await action();
      setPending(null);
      setOpen(null);
      setNotice(done);
      await sessions.reload();
    } catch (failure) {
      const reason = failure instanceof ApiError ? failure.reason : undefined;
      if (reason === "session_not_found") {
        setError("Esse aparelho já não está conectado.");
        await sessions.reload();
      } else {
        setError(reason === "current_session_unknown" ? "Saia do sistema, entre de novo e repita a ação." : "Não foi possível desconectar. Tente de novo.");
      }
    } finally {
      setBusy(false);
    }
  }

  const factor = security.data;
  const devices = sessions.data?.devices ?? [];
  const others = devices.filter((device) => !device.current);
  const confirmError = error ? <p className="cfg__erro" role="alert">{error}</p> : null;

  return (
    <>
      <section className="pat-card cfg-linha" aria-labelledby="cfg-senha">
        <div>
          <h2 className="cfg__titulo" id="cfg-senha">Senha</h2>
          <p className="cfg__sub">{PASSWORD_CHANGE_SESSION_WARNING}</p>
        </div>
        <button type="button" className="pat-btn" onClick={() => ask({ kind: "password" })}>
          <KeyRound size={16} aria-hidden="true" />
          Trocar senha
        </button>
      </section>

      <section className="pat-card" aria-labelledby="cfg-fator">
        <div className="cfg-cabeca">
          <div>
            <h2 className="cfg__titulo" id="cfg-fator">Segundo fator</h2>
            <p className="cfg__sub">Um código do aplicativo autenticador, pedido além da senha.</p>
          </div>
          {factor ? (
            factor.secondFactorActive ? (
              <StatusPill label="Ativo" bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" icon={<ShieldCheck size={12} />} />
            ) : (
              <StatusPill label="Não ativo" bg="var(--ps-aviso-fundo)" fg="var(--ps-texto)" icon={<TriangleAlert size={12} />} />
            )
          ) : null}
        </div>
        <BlockState block={security} label="o segundo fator" />
        {factor?.secondFactorActive ? (
          <div className="cfg-linha">
            <p className="cfg__texto">
              {factor.recoveryCodesRemaining === 0 ? "Nenhum código de reserva" : `${factor.recoveryCodesRemaining} ${factor.recoveryCodesRemaining === 1 ? "código de reserva" : "códigos de reserva"}`}
            </p>
            <button type="button" className="pat-btn" onClick={() => ask({ kind: "recovery" })}>{factor.recoveryCodesRemaining === 0 ? "Criar códigos de reserva" : "Criar novos códigos de reserva"}</button>
          </div>
        ) : null}
        {factor && !factor.secondFactorActive ? (
          <div className="cfg-linha">
            <p className="cfg__texto">
              Para ativar, você confirma a sua senha atual e cadastra o celular.
              {factor.secondFactorRequired ? " O segundo fator é obrigatório para o seu perfil." : ""}
            </p>
            <button type="button" className="pat-btn pat-btn--primary" onClick={() => ask({ kind: "activate" })}>Ativar</button>
          </div>
        ) : null}
      </section>

      <section className="pat-card" aria-labelledby="cfg-aparelhos">
        <div className="cfg-cabeca">
          <div>
            <h2 className="cfg__titulo" id="cfg-aparelhos">Aparelhos conectados</h2>
            <p className="cfg__sub">Os que estão conectados nesta organização. Clique num deles para ver os detalhes.</p>
          </div>
          {others.length > 0 ? (
            <button type="button" className="pat-btn" onClick={() => ask({ kind: "others" })}>Sair dos outros</button>
          ) : null}
        </div>
        <BlockState block={sessions} label="os aparelhos conectados" />
        {notice ? (
          <p className="cfg__aviso" role="status">
            <Check size={15} aria-hidden="true" /> {notice}
          </p>
        ) : null}
        {sessions.data && devices.length === 0 ? <p className="cfg__texto">Nenhum aparelho conectado para mostrar.</p> : null}
        {devices.length > 0 ? (
          <ul className="cfg-lista">
            {devices.map((device) => {
              const Icon = deviceIcon(device.deviceLabel);
              const expanded = open === device.id;
              return (
                <li key={device.id}>
                  <button type="button" className="cfg-lin" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : device.id)}>
                    <Icon size={18} aria-hidden="true" />
                    <span title={device.deviceLabel}>{device.deviceLabel}</span>
                    {device.current ? (
                      <StatusPill label="Este aparelho" bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" />
                    ) : (
                      <em>{formatMoment(device.lastActivityAt)}</em>
                    )}
                    <ChevronDown size={16} aria-hidden="true" className="cfg-lin__seta" />
                  </button>
                  {expanded ? (
                    <div className="cfg-det">
                      <dl className="cfg__dados">
                        <dt>Entrou em</dt>
                        <dd>{formatMoment(device.signedInAt)}</dd>
                        <dt>Último uso</dt>
                        <dd>{formatMoment(device.lastActivityAt)}</dd>
                      </dl>
                      {device.current ? (
                        <p className="cfg__texto">É o aparelho que você está usando agora. Para sair dele, use "Sair" no menu.</p>
                      ) : (
                        <button type="button" className="pat-btn pat-btn--perigo" onClick={() => ask({ kind: "one", device })}>
                          <LogOut size={16} aria-hidden="true" />
                          Sair deste aparelho
                        </button>
                      )}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
      </section>

      {sessions.data ? (
        <section className="pat-card" aria-labelledby="cfg-acessos">
          <h2 className="cfg__titulo" id="cfg-acessos">Últimos acessos</h2>
          <p className="cfg__sub">Se não reconhecer algum, troque a senha.</p>
          {sessions.data.recentAccesses.length === 0 ? (
            <p className="cfg__texto">Nenhum acesso registrado.</p>
          ) : (
            // Registro curto (10 no máximo), só para ler: os mesmos pares de "Seus dados", sem linha que abre.
            <dl className="cfg__dados cfg__dados--acessos">
              {sessions.data.recentAccesses.map((access, index) => (
                <Fragment key={`${access.signedInAt}-${index}`}>
                  <dt>{formatMoment(access.signedInAt)}</dt>
                  <dd title={access.deviceLabel}>{access.deviceLabel}</dd>
                </Fragment>
              ))}
            </dl>
          )}
        </section>
      ) : null}

      {pending?.kind === "password" ? (
        <AccountDialog title="Trocar a senha?" onClose={close}>
          <p>{PASSWORD_CHANGE_SESSION_WARNING} Salve o que estiver fazendo antes de continuar.</p>
          <div className="cfg-janela__acoes">
            <button type="button" className="pat-btn" data-foco="" onClick={close}>Cancelar</button>
            <button
              type="button"
              className="pat-btn pat-btn--primary"
              onClick={() => navigate("/change-password", { state: { voltarPara: scope === "platform" ? PLATFORM_ACCOUNT_PATH : ACCOUNT_PATH } })}
            >
              Continuar
            </button>
          </div>
        </AccountDialog>
      ) : null}

      {pending?.kind === "others" ? (
        <AccountDialog title="Sair dos outros aparelhos?" onClose={close}>
          <p>Esta ação encerra suas outras sessões em todos os pátios desta organização. Este aparelho continua conectado.</p>
          {confirmError}
          <div className="cfg-janela__acoes">
            <button type="button" className="pat-btn" data-foco="" disabled={busy} onClick={close}>Cancelar</button>
            <button
              type="button"
              className="pat-btn pat-btn--primary"
              disabled={busy}
              onClick={() => void revoke(() => revokeOtherAccountSessions(context), "Os outros aparelhos foram desconectados.")}
            >
              {busy ? "Saindo…" : "Sair dos outros"}
            </button>
          </div>
        </AccountDialog>
      ) : null}

      {pending?.kind === "one" ? (
        <AccountDialog title="Sair deste aparelho?" onClose={close}>
          <p><b>{pending.device.deviceLabel}</b> perde o acesso no próximo clique e precisa entrar de novo.</p>
          {confirmError}
          <div className="cfg-janela__acoes">
            <button type="button" className="pat-btn" data-foco="" disabled={busy} onClick={close}>Cancelar</button>
            <button
              type="button"
              className="pat-btn pat-btn--primary"
              disabled={busy}
              onClick={() => void revoke(() => revokeAccountSession(context, pending.device.id), "Aparelho desconectado.")}
            >
              {busy ? "Saindo…" : "Sair deste aparelho"}
            </button>
          </div>
        </AccountDialog>
      ) : null}

      {pending?.kind === "recovery" && factor ? <RecoveryCodesDialog context={context} remaining={factor.recoveryCodesRemaining} onClose={close} onCreated={() => { setPending(null); void security.reload(); }} /> : null}

      {pending?.kind === "activate" ? (
        <SecondFactorDialog
          context={context}
          onClose={() => setPending(null)}
          onEnabled={() => {
            setNotice("Segundo fator ativado");
            setPending(null);
            void security.reload();
          }}
        />
      ) : null}
    </>
  );
}

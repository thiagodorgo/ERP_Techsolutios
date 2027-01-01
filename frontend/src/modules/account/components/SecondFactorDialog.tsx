// Ativação: senha atual e confirmação no aplicativo, sem criar códigos de reserva.
import { useState, type FormEvent } from "react";

import { QrCode } from "../../../components/QrCode";
import { PasswordInput } from "../../../components/ui";
import { ApiError } from "../../../services/api/client";
import { confirmSecondFactor, startSecondFactor, type AccountContext } from "../account.service";
import { AccountDialog } from "./AccountDialog";

const FAILURES: Readonly<Record<string, string>> = {
  invalid_credentials: "A senha atual não confere.",
  account_locked: "Conta bloqueada por tentativas. Fale com quem administra os usuários.",
  credential_unavailable: "Não é possível ativar por aqui. Fale com quem administra os usuários.",
  invalid_mfa_code: "Código não confere. Confira o relógio do celular e digite o código que aparece agora.",
};

const failureMessage = (error: unknown) =>
  (error instanceof ApiError && error.reason && FAILURES[error.reason]) || "Não foi possível ativar agora. Tente de novo.";

export function SecondFactorDialog({ context, onClose, onEnabled }: { readonly context: AccountContext; readonly onClose: () => void; readonly onEnabled: () => void }) {
  const [password, setPassword] = useState("");
  const [enrollment, setEnrollment] = useState<Awaited<ReturnType<typeof startSecondFactor>> | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    if (!busy) onClose();
  };

  async function run(event: FormEvent, action: () => Promise<void>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(failureMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  const alert = error ? <p className="cfg__erro" role="alert">{error}</p> : null;

  if (enrollment) {
    return (
      <AccountDialog title="Cadastrar no aplicativo autenticador" onClose={close}>
        <form
          onSubmit={(event) =>
            void run(event, async () => {
              await confirmSecondFactor(context, code.trim());
              setEnrollment(null);
              onEnabled();
            })
          }
        >
          <div className="cfg-janela__colunas">
            <div>
              {enrollment.otpauthUri ? (
                <>
                  <p>1. Escaneie o código com o aplicativo autenticador do celular.</p>
                  <QrCode size={156} value={enrollment.otpauthUri} label="QR code para cadastrar esta conta no aplicativo de códigos" />
                  <details>
                    <summary>Digitar a chave manualmente</summary>
                    <code className="cfg-chave">{enrollment.secret.match(/.{1,4}/g)?.join(" ")}</code>
                  </details>
                </>
              ) : (
                <>
                  <p>1. No aplicativo autenticador do celular, adicione uma conta e digite esta chave:</p>
                  <code className="cfg-chave">{enrollment.secret.match(/.{1,4}/g)?.join(" ")}</code>
                </>
              )}
            </div>
            <label className="ui-field">
              <span>2. Digite o código que o aplicativo mostrar</span>
              <input className="ui-input" data-foco="" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} />
            </label>
          </div>
          {alert}
          <div className="cfg-janela__acoes">
            <button type="button" className="pat-btn" disabled={busy} onClick={close}>Cancelar</button>
            <button type="submit" className="pat-btn pat-btn--primary" disabled={busy || code.length !== 6}>{busy ? "Confirmando…" : "Confirmar"}</button>
          </div>
        </form>
      </AccountDialog>
    );
  }

  return (
    <AccountDialog title="Ativar o segundo fator" onClose={close}>
      <form
        onSubmit={(event) =>
          void run(event, async () => {
            const enrollment = await startSecondFactor(context, password);
            setPassword("");
            setEnrollment(enrollment);
          })
        }
      >
        <div className="cfg-janela__colunas">
          <p>Depois de ativado, a entrada pede a senha e um código do aplicativo autenticador do seu celular. Antes, confirme que é você.</p>
          <PasswordInput label="Senha atual" data-foco="" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />
        </div>
        {alert}
        <div className="cfg-janela__acoes">
          <button type="button" className="pat-btn" disabled={busy} onClick={close}>Cancelar</button>
          <button type="submit" className="pat-btn pat-btn--primary" disabled={busy || !password}>{busy ? "Conferindo…" : "Continuar"}</button>
        </div>
      </form>
    </AccountDialog>
  );
}

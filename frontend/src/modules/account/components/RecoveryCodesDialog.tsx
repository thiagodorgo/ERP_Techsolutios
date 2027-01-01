import { useState, type FormEvent } from "react";

import { PasswordInput } from "../../../components/ui";
import { ApiError } from "../../../services/api/client";
import { createSecondFactorRecoveryCodes, type AccountContext } from "../account.service";
import { AccountDialog } from "./AccountDialog";

/** Os códigos na tela, só na memória: a janela só fecha depois que a pessoa diz que guardou, porque eles não aparecem de novo. */
export function RecoveryCodesStep({ codes, onDone }: { readonly codes: readonly string[]; readonly onDone: () => void }) {
  const [kept, setKept] = useState(false);
  const close = () => {
    if (kept) onDone();
  };
  return (
    <AccountDialog title="Guarde os códigos de recuperação" onClose={close}>
      <p>Cada código vale uma vez e serve para entrar se você ficar sem o celular. Eles não aparecem de novo.</p>
      <ul className="cfg-codigos">
        {codes.map((item) => (
          <li key={item}>
            <code>{item}</code>
          </li>
        ))}
      </ul>
      <label className="cfg-marcar">
        <input type="checkbox" data-foco="" checked={kept} onChange={(event) => setKept(event.target.checked)} />
        Guardei os códigos em um lugar seguro
      </label>
      <div className="cfg-janela__acoes">
        <button type="button" className="pat-btn pat-btn--primary" disabled={!kept} onClick={close}>Concluir</button>
      </div>
    </AccountDialog>
  );
}

export function RecoveryCodesDialog({ context, remaining, onClose, onCreated }: { readonly context: AccountContext; readonly remaining: number; readonly onClose: () => void; readonly onCreated: () => void }) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<readonly string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await createSecondFactorRecoveryCodes(context, password, code);
      setPassword("");
      setCode("");
      setCodes(result);
    } catch (failure) {
      const reason = failure instanceof ApiError ? failure.reason : undefined;
      setError(reason === "invalid_credentials" ? "A senha atual não confere." : reason === "invalid_mfa_code" ? "O código não confere." : reason === "second_factor_locked" || reason === "account_locked" ? "Conta bloqueada por tentativas." : "Não foi possível criar os códigos. Tente de novo.");
    } finally {
      setBusy(false);
    }
  }
  if (codes) return <RecoveryCodesStep codes={codes} onDone={onCreated} />;
  return (
    <AccountDialog title={remaining === 0 ? "Criar códigos de reserva" : "Criar novos códigos de reserva"} onClose={() => { if (!busy) onClose(); }}>
      <form onSubmit={(event) => void submit(event)}>
        <div className="cfg-janela__colunas">
          <PasswordInput label="Senha atual" data-foco="" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />
          <label className="ui-field">
            <span>Código do aplicativo</span>
            <input className="ui-input" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} />
          </label>
        </div>
        {error ? <p className="cfg__erro" role="alert">{error}</p> : null}
        <div className="cfg-janela__acoes">
          <button type="button" className="pat-btn" disabled={busy} onClick={onClose}>Cancelar</button>
          <button type="submit" className="pat-btn pat-btn--primary" disabled={busy || !password || code.length !== 6}>{busy ? "Criando…" : "Criar códigos"}</button>
        </div>
      </form>
    </AccountDialog>
  );
}

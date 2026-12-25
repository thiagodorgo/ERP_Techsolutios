import { useState, type FormEvent } from "react";
import { CircleAlert } from "lucide-react";

import { PasswordInput } from "../../components/ui";

type Props = {
  busy: boolean;
  error: string;
  onContinue: (password: string) => Promise<void>;
  onBack: () => void;
};

// Cadastro forçado do segundo fator vindo da troca de pátio: a senha atual vive só nesta etapa e some com
// ela (ao avançar para o cadastro ou ao voltar).
export function SecondFactorPasswordStep({ busy, error, onContinue, onBack }: Props) {
  const [password, setPassword] = useState("");
  function submit(event: FormEvent) {
    event.preventDefault();
    if (password) void onContinue(password);
  }
  return (
    <>
      <h1 className="ps-login__titulo">Proteja sua conta</h1>
      <p className="ps-login__sub">Digite sua senha para cadastrar o segundo fator.</p>
      {error ? (
        <div role="alert" data-faixa="erro" className="ps-login__faixa">
          <CircleAlert size={16} aria-hidden="true" />
          <p>{error}</p>
        </div>
      ) : null}
      <form className="ps-login__form" onSubmit={submit}>
        <div className="ps-login__campo">
          <PasswordInput
            label="Senha"
            id="enroll-password"
            className="ps-login__input"
            autoComplete="current-password"
            placeholder="••••••••"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </div>
        <button type="submit" className="ps-login__botao" disabled={busy || !password} aria-busy={busy ? true : undefined}>
          {busy ? <span className="ps-login__giro" aria-hidden="true" /> : null}
          <span>{busy ? "Continuando…" : "Continuar"}</span>
        </button>
        <button type="button" className="ps-login__esqueci" onClick={onBack}>Voltar</button>
      </form>
    </>
  );
}

import { useEffect, useRef, useState, type FormEvent } from "react";

type Props = {
  busy: boolean;
  error: string;
  onConfirm: (code: string) => Promise<void>;
  onBack: () => void;
};

export function SecondFactorStep({ busy, error, onConfirm, onBack }: Props) {
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), [recovery]);
  function submit(event: FormEvent) {
    event.preventDefault();
    void onConfirm(code.trim());
  }
  return <form className="ps-login__form" onSubmit={submit}>
    <h1 className="ps-login__titulo">Confirme que é você</h1>
    <p className="ps-login__sub">Informe o código do seu aplicativo autenticador.</p>
    {error ? <p role="alert" className="ps-login__nota">{error}</p> : null}
    <label className="ps-login__rotulo" htmlFor="second-factor-code">{recovery ? "Código de recuperação" : "Código de 6 dígitos"}</label>
    <input ref={input} id="second-factor-code" className="ps-login__input" inputMode={recovery ? "text" : "numeric"} autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.target.value)} />
    <button type="button" className="ps-login__esqueci" onClick={() => { setRecovery((value) => !value); setCode(""); }}>{recovery ? "Usar código do aplicativo" : "Usar um código de recuperação"}</button>
    <button type="submit" className="ps-login__botao" disabled={busy || !code.trim()}>{busy ? "Confirmando…" : "Confirmar"}</button>
    <button type="button" className="ps-login__esqueci" onClick={onBack}>Voltar</button>
  </form>;
}

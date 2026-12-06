import { useEffect, useRef, useState, type FormEvent } from "react";
import type { SecondFactorEnrollment } from "../../modules/auth/types";

type Props = {
  enrollment: SecondFactorEnrollment;
  busy: boolean;
  error: string;
  recoveryCodes: readonly string[];
  onConfirm: (code: string) => Promise<void>;
  onFinish: () => void;
  onBack: () => void;
};

export function SecondFactorEnrollmentStep(props: Props) {
  const [code, setCode] = useState("");
  const [saved, setSaved] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  if (props.recoveryCodes.length > 0) return <section>
    <h1 className="ps-login__titulo">Guarde seus códigos</h1>
    <ul>{props.recoveryCodes.map((item) => <li key={item}><code>{item}</code></li>)}</ul>
    <label><input type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} /> Guardei meus códigos</label>
    <button className="ps-login__botao" disabled={!saved} onClick={props.onFinish}>Entrar</button>
  </section>;
  function submit(event: FormEvent) { event.preventDefault(); void props.onConfirm(code.trim()); }
  return <form className="ps-login__form" onSubmit={submit}>
    <h1 className="ps-login__titulo">Proteja sua conta</h1>
    <p className="ps-login__sub">Adicione esta chave ao seu aplicativo autenticador.</p>
    <code>{props.enrollment.secret.match(/.{1,4}/g)?.join(" ")}</code>
    <a href={props.enrollment.otpauthUri}>Abrir no aplicativo autenticador</a>
    {props.error ? <p role="alert">{props.error}</p> : null}
    <input ref={input} className="ps-login__input" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.target.value)} />
    <button className="ps-login__botao" disabled={props.busy || !code.trim()}>{props.busy ? "Confirmando…" : "Confirmar"}</button>
    <button type="button" className="ps-login__esqueci" onClick={props.onBack}>Voltar</button>
  </form>;
}

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CircleAlert, Copy, Download } from "lucide-react";

import { QrCode } from "../../components/QrCode";
import type { SecondFactorVerificationError } from "../../modules/auth/auth.adapter";
import type { SecondFactorEnrollment } from "../../modules/auth/types";

const CODE_LENGTH = 6;

type Props = {
  /** A chave e o endereço do QR code. Nulo quando a etapa já não precisa deles: vencida ou confirmada. */
  enrollment: SecondFactorEnrollment | null;
  busy: boolean;
  error: string;
  /** O motivo da recusa: código errado e tempo vencido têm texto próprio nesta tela. */
  failure?: SecondFactorVerificationError["failure"] | null;
  /** Quando esta etapa deixa de valer no servidor (relógio deste navegador, em ms). */
  expiresAt?: number | null;
  recoveryCodes: readonly string[];
  onConfirm: (code: string) => Promise<void>;
  onFinish: () => void;
  onBack: () => void;
  /** A etapa venceu: quem guarda a chave a descarta. */
  onExpired?: () => void;
};

export function SecondFactorEnrollmentStep(props: Props) {
  const timeIsUp = useTimeIsUp(props.expiresAt ?? null);
  if (props.recoveryCodes.length > 0) return <RecoveryCodes codes={props.recoveryCodes} onFinish={props.onFinish} />;
  // Um envio em andamento termina antes: a resposta do servidor é a que vale.
  if (!props.enrollment || (!props.busy && (timeIsUp || props.failure === "expired"))) {
    return <Expired onRestart={props.onBack} onExpired={props.onExpired} />;
  }
  return <EnrollmentForm {...props} enrollment={props.enrollment} />;
}

function EnrollmentForm({ enrollment, busy, error, failure, expiresAt, onConfirm, onBack }: Props & { readonly enrollment: SecondFactorEnrollment }) {
  const [code, setCode] = useState("");
  const [showKey, setShowKey] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const title = useRef<HTMLHeadingElement>(null);

  // Na tela larga, direto no campo. No celular, no título: o teclado aberto cobriria o QR code.
  useEffect(() => {
    const narrow = window.matchMedia?.("(max-width: 900px)").matches;
    (narrow ? title : input).current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!error || busy) return;
    setCode("");
    input.current?.focus();
  }, [error, busy]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!busy && code.length === CODE_LENGTH) void onConfirm(code);
  }

  return (
    <form className="ps-login__form" onSubmit={submit}>
      <h1 className="ps-login__titulo" ref={title} tabIndex={-1}>Proteja sua conta</h1>
      <div className="ps-login__cadastro">
        <ol className="ps-login__passos">
          <li>No celular, abra o Google Authenticator ou outro aplicativo de códigos.</li>
          <li>Toque em <b>+</b> e {showKey ? "escolha digitar a chave." : "leia o QR code desta tela."}</li>
          <li>Digite aqui os 6 números que aparecerem.</li>
        </ol>
        <div className="ps-login__qr">
          {showKey ? null : (
            <QrCode className="ps-login__qr-desenho" value={enrollment.otpauthUri} label="QR code para cadastrar esta conta no aplicativo de códigos" />
          )}
          <button type="button" className="ps-login__esqueci" aria-expanded={showKey} aria-controls="enroll-key" onClick={() => setShowKey((value) => !value)}>
            {showKey ? "Mostrar o QR code" : "Não consigo ler o QR"}
          </button>
          {/* Depois do botão que a abre, para o Tab seguir a leitura. Fechada, a chave não está na página. */}
          <div id="enroll-key" hidden={!showKey}>
            {showKey ? (
              <div className="ps-login__chave">
                <p>Passe esta chave para o aplicativo:</p>
                <code>{enrollment.secret.match(/.{1,4}/g)?.join(" ")}</code>
                <CopyButton text={enrollment.secret} label="Copiar" />
                <a className="ps-login__esqueci ps-login__abrir" href={enrollment.otpauthUri} rel="noreferrer">Abrir neste celular</a>
              </div>
            ) : null}
          </div>
        </div>
        <div className="ps-login__confirma">
          {error ? (
            <Notice id="enroll-error">
              {failure === "invalid_code"
                ? "O código não confere. Use o que aparece agora na entrada mais nova e confira a hora do celular."
                : error}
            </Notice>
          ) : null}
          <label className="ps-login__rotulo" htmlFor="enroll-code">Código de 6 números</label>
          {/* Sem `maxLength`: ele cortaria "123 456" colado antes de o espaço sair. */}
          <input
            ref={input}
            id="enroll-code"
            className="ps-login__input"
            inputMode="numeric"
            autoComplete="one-time-code"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "enroll-error enroll-time" : "enroll-time"}
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, CODE_LENGTH))}
          />
          <button type="submit" className="ps-login__botao" disabled={busy || code.length < CODE_LENGTH} aria-busy={busy ? true : undefined}>
            {busy ? <span className="ps-login__giro" aria-hidden="true" /> : null}
            <span>{busy ? "Confirmando…" : "Confirmar"}</span>
          </button>
          <p className="ps-login__prazo" id="enroll-time">Esta tela vale por 5 minutos{expiresAt ? `, até ${formatTime(expiresAt)}` : ""}.</p>
          <button type="button" className="ps-login__esqueci" onClick={onBack}>Voltar</button>
        </div>
      </div>
    </form>
  );
}

function Expired({ onRestart, onExpired }: { readonly onRestart: () => void; readonly onExpired?: () => void }) {
  const title = useFocusOnMount();
  // Uma vez, ao vencer: a etapa não volta a valer sem um cadastro novo.
  useEffect(() => onExpired?.(), []);
  return (
    <section>
      <h1 className="ps-login__titulo" ref={title} tabIndex={-1}>O tempo acabou</h1>
      <p className="ps-login__sub">Esta tela vale por 5 minutos. Para continuar:</p>
      <ol className="ps-login__passos">
        <li>No aplicativo do celular, apague a entrada que você criou agora. Ela não vale mais.</li>
        <li>Entre de novo com o seu e-mail e a sua senha.</li>
        <li>Leia o QR code novo.</li>
      </ol>
      <button type="button" className="ps-login__botao" onClick={onRestart}>Entrar de novo</button>
    </section>
  );
}

function RecoveryCodes({ codes, onFinish }: { readonly codes: readonly string[]; readonly onFinish: () => void }) {
  const [saved, setSaved] = useState(false);
  const title = useFocusOnMount();
  const list = codes.join("\r\n");
  return (
    <section>
      <h1 className="ps-login__titulo" ref={title} tabIndex={-1}>Guarde seus códigos</h1>
      <p className="ps-login__sub">Sem o celular, use um destes códigos para entrar. Cada um vale uma vez, e eles não aparecem de novo.</p>
      <ul className="ps-login__codigos">
        {codes.map((item) => (
          <li key={item}><code>{item}</code></li>
        ))}
      </ul>
      <div className="ps-login__acoes">
        <CopyButton text={list} label="Copiar" />
        <button type="button" className="ps-login__esqueci" onClick={() => downloadText("codigos-de-recuperacao.txt", `Códigos de recuperação. Cada um vale uma vez.\r\n\r\n${list}\r\n`)}>
          <Download size={16} aria-hidden="true" /> Baixar
        </button>
      </div>
      <label className="ps-login__marcar">
        <input type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} /> Guardei meus códigos
      </label>
      <button type="button" className="ps-login__botao" disabled={!saved} onClick={onFinish}>Entrar</button>
    </section>
  );
}

function CopyButton({ text, label }: { readonly text: string; readonly label: string }) {
  const [result, setResult] = useState<"" | "ok" | "failed">("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setResult("ok");
    } catch {
      setResult("failed");
    }
  }
  return (
    <>
      <button type="button" className="ps-login__esqueci" onClick={() => void copy()}>
        <Copy size={16} aria-hidden="true" /> {label}
      </button>
      <span className="ps-login__copiado" role="status">
        {result === "ok" ? "Copiado." : result === "failed" ? "Não deu para copiar. Selecione o texto e copie." : ""}
      </span>
    </>
  );
}

function Notice({ id, children }: { readonly id: string; readonly children: ReactNode }) {
  return (
    <div role="alert" id={id} data-faixa="erro" className="ps-login__faixa">
      <CircleAlert size={16} aria-hidden="true" />
      <p>{children}</p>
    </div>
  );
}

function useFocusOnMount() {
  const target = useRef<HTMLHeadingElement>(null);
  useEffect(() => target.current?.focus(), []);
  return target;
}

/** Confere o relógio a cada segundo (e não um disparo único, que atrasa com a aba parada). */
function useTimeIsUp(expiresAt: number | null): boolean {
  const [timeIsUp, setTimeIsUp] = useState(false);
  useEffect(() => {
    if (expiresAt === null) return;
    const check = () => setTimeIsUp(Date.now() >= expiresAt);
    check();
    const timer = window.setInterval(check, 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt]);
  return timeIsUp;
}

function formatTime(at: number): string {
  return new Date(at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

function downloadText(name: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

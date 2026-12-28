import { useCallback, useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";

import { Alert, Button, Modal } from "../../../../components/ui";
import type { CashOutNotice } from "../useCashOut";

// A moldura das janelas novas do Caixa, com o mesmo comportamento da `CaixaPatioModal`: paisagem, Esc fecha, o foco entra
// e fica na janela, e volta para quem a abriu. Classes `quitacao__*` já existentes.

export function CaixaJanela({ title, subtitle, busy = false, step = "", onClose, children }: {
  readonly title: string;
  readonly subtitle?: ReactNode;
  readonly busy?: boolean;
  /** Etapa da janela: ao mudar, o foco vai para o elemento marcado com `data-foco`. */
  readonly step?: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const dismiss = useCallback(() => {
    if (!busy) onClose();
  }, [busy, onClose]);
  useEffect(() => {
    const onKey = (event: Event) => {
      if ((event as KeyboardEvent).key === "Escape") dismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dismiss]);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    return () => opener?.focus?.();
  }, []);
  useEffect(() => {
    rootRef.current?.querySelector<HTMLElement>("[data-foco]")?.focus();
  }, [step]);

  function keepFocusInside(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key !== "Tab") return;
    const dialog = rootRef.current?.closest("[role='dialog']");
    const stops = [...(dialog?.querySelectorAll<HTMLElement>("button, input, textarea") ?? [])].filter((el) => !(el as HTMLButtonElement).disabled);
    const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
    if (stops.length > 0 && document.activeElement === edge) {
      event.preventDefault();
      (event.shiftKey ? stops[stops.length - 1] : stops[0])!.focus();
    }
  }

  return (
    <Modal title={title} open onClose={dismiss} size="lg">
      <div ref={rootRef} className="quitacao caixa-patio__janela cx-janela" onKeyDown={keepFocusInside}>
        {subtitle ? <p className="quitacao__veiculo">{subtitle}</p> : null}
        {children}
      </div>
    </Modal>
  );
}

export function Aviso({ notice }: { readonly notice: CashOutNotice }) {
  return <div role={notice.tone === "danger" ? "alert" : "status"}><Alert title={notice.title} tone={notice.tone}>{notice.text}</Alert></div>;
}

export function Fato({ label, children, strong = false }: { readonly label: string; readonly children: ReactNode; readonly strong?: boolean }) {
  return <div><dt>{label}</dt><dd>{strong ? <strong className="caixa-patio__total">{children}</strong> : children}</dd></div>;
}

/** Janela pequena de decisão: o que vai acontecer, o motivo quando ele é obrigatório, e um botão. */
export function JanelaDecisao({ title, subtitle, facts, effect, reasonLabel, confirm, danger = false, busy, notice, reason = "", onReason, missing = false, missingText, onConfirm, onClose }: {
  readonly title: string;
  readonly subtitle: ReactNode;
  readonly facts: ReactNode;
  readonly effect: string;
  readonly reasonLabel?: string;
  readonly confirm: string;
  readonly danger?: boolean;
  readonly busy: boolean;
  readonly notice: CashOutNotice | null;
  readonly reason?: string;
  readonly onReason?: (reason: string) => void;
  readonly missing?: boolean;
  /** A frase do texto obrigatório vazio, quando não é um motivo de estorno. */
  readonly missingText?: string;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}) {
  return (
    <CaixaJanela title={title} subtitle={subtitle} busy={busy} onClose={onClose}>
      <form className="quitacao" noValidate aria-label={title} onSubmit={(event) => { event.preventDefault(); onConfirm(); }}>
        {notice ? <Aviso notice={notice} /> : null}
        <div className="quitacao__colunas cx-janela__duas">
          <section className="quitacao__coluna"><dl className="quitacao__fatos">{facts}</dl></section>
          <section className="quitacao__coluna">
            {reasonLabel ? (
              <label className="ui-field">
                <span>{`${reasonLabel} *`}</span>
                <textarea className="ui-input" name="motivo" maxLength={500} value={reason} disabled={busy} aria-invalid={missing} data-foco="" onChange={(event) => onReason?.(event.target.value)} />
              </label>
            ) : null}
            {missing ? <p className="quitacao__erro" role="alert">{missingText ?? "Escreva o motivo, com pelo menos 3 letras."}</p> : null}
            <p className="quitacao__ajuda">{effect}</p>
          </section>
        </div>
        <footer className="quitacao__rodape">
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Voltar</Button>
          <Button type="submit" variant={danger ? "danger" : "primary"} disabled={busy} data-foco={reasonLabel ? undefined : ""}>{busy ? "Enviando…" : confirm}</Button>
        </footer>
      </form>
    </CaixaJanela>
  );
}

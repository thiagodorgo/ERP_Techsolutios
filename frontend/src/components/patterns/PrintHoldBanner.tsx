import { AlertTriangle } from "lucide-react";

// B-LEG-IMPRESSOS-CONF — o papel só sai com a leitura concluída da organização e da filial atuais. Enquanto falta uma
// leitura (ou ela falhou), a impressão fica travada e esta faixa diz o que falta. "Vazio" só quando o servidor respondeu
// vazio: falha de leitura nunca vira afirmação no papel.
export type PrintReading = {
  readonly state: "reading" | "failed" | "read";
  /** O que falta ler, como a pessoa lê: "a guia de débitos". */
  readonly missing?: string;
  readonly onRetry?: () => void;
};

export function PrintHoldBanner({ reading }: { readonly reading: PrintReading }) {
  if (reading.state === "read") return null;
  const failed = reading.state === "failed";
  return (
    <div role={failed ? "alert" : "status"} data-impressao-travada={reading.state} className={failed ? "pat-banner pat-banner--warning" : "pat-banner"}>
      {failed ? <AlertTriangle size={14} aria-hidden="true" /> : null}
      <span>{failed ? `Impressão travada: não foi possível ler ${reading.missing}.` : `A impressão espera a leitura: ${reading.missing}.`}</span>
      {failed && reading.onRetry ? (
        <button type="button" className="pat-link" onClick={reading.onRetry}>
          Tentar de novo
        </button>
      ) : null}
    </div>
  );
}

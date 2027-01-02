import { useRef, useState, type FormEvent } from "react";

import { Button } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { normalizePlate } from "../../../stock-custody/stock-custody.service";
import { useFinanceStatementAccess } from "../../../finance/pages/financeiro.access";
import { getProcess, listProcessesFromApi } from "../../processes/processes.service";
import type { ProcessDetail, ProcessListItem } from "../../processes/processes.types";
import { QuitacaoModal } from "../../release/components/QuitacaoModal";
import type { RegisteredSettlement, ReleaseApiContext } from "../../release/release.types";
import { Aviso, CaixaJanela } from "./CaixaJanela";

// B-PAGINA-DO-CAIXA F3 — "Receber": acha o veículo pela placa e abre a MESMA janela de quitação da ficha. Valor, reenvio,
// clique duplo e resposta perdida moram nela; aqui só se procura.

const MAX_FOUND = 10;

export function ReceberPorPlaca({ context, yardId, yardNames, onRegistered, onClose }: {
  readonly context: ReleaseApiContext;
  /** Pátio escolhido na página; sem ele, procura em todos os que a pessoa alcança. */
  readonly yardId: string | undefined;
  readonly yardNames: ReadonlyMap<string, string>;
  /** O débito mudou: quem abriu relê a página e abre a linha deste veículo. */
  readonly onRegistered: (processId: string, registered: boolean) => void;
  readonly onClose: () => void;
}) {
  const { can } = usePermissions();
  const canOpenStatement = useFinanceStatementAccess();
  const [plate, setPlate] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [found, setFound] = useState<readonly ProcessListItem[]>([]);
  const [process, setProcess] = useState<ProcessDetail | null>(null);
  const inFlight = useRef(false);

  async function exclusive(work: () => Promise<void>): Promise<void> {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setProblem(null);
    setFailed(false);
    try {
      await work();
    } catch {
      setFailed(true);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function openSettlement(processId: string): Promise<void> {
    const detail = await getProcess(context, processId);
    if (detail === null) throw new Error("processo sem dados");
    setProcess(detail);
  }

  function search(event: FormEvent): void {
    event.preventDefault();
    const typed = normalizePlate(plate);
    if (typed.length < 3) return setProblem("Digite a placa do veículo.");
    void exclusive(async () => {
      setFound([]);
      const answer = await listProcessesFromApi(context, { plate: typed, yardId, limit: MAX_FOUND });
      if (answer.source === "fallback") {
        if (answer.fallbackStatus === 403) return setProblem("O seu acesso não inclui os veículos do pátio. Peça ao administrador.");
        throw new Error("busca sem resposta");
      }
      if (answer.items.length === 0) return setProblem(`Nenhum veículo com a placa ${typed} ${yardId ? "neste pátio" : "nos seus pátios"}. Confira a placa.`);
      const only = answer.items.length === 1 ? answer.items[0]! : null;
      if (only && normalizePlate(only.vehiclePlate ?? "") === typed) return openSettlement(only.id);
      setFound(answer.items);
    });
  }

  if (process) {
    const handleRegistered = (result: RegisteredSettlement | null) => onRegistered(process.id, result !== null);
    return (
      <QuitacaoModal
        process={process} context={context}
        canOpenStatement={canOpenStatement}
        canViewReceipt={can("financial_titles:read") && (can("financial_entries:read") || can("finance:read"))}
        canSeeOnlinePayment={can("impound_payments:read") && can("screen:impound_online_payment")}
        onChanged={handleRegistered} // REREAD_AFTER_SETTLE
        onClose={onClose}
      />
    );
  }

  return (
    <CaixaJanela title="Receber" subtitle="Digite a placa para abrir a quitação do veículo." busy={busy} step={found.length > 0 ? "lista" : "placa"} onClose={onClose}>
      <form className="quitacao" onSubmit={search} noValidate aria-label="Receber pela placa">
        {failed ? <Aviso notice={{ tone: "warning", title: "Não foi possível procurar", text: "O servidor não respondeu como esperado. Nada foi recebido. Procure de novo." }} /> : null}
        <div className="quitacao__colunas cx-janela__duas">
          <section className="quitacao__coluna">
            <label className="ui-field">
              <span>Placa *</span>
              <input className="ui-input cx-placa" name="placa" autoComplete="off" autoCapitalize="characters" maxLength={8} value={plate} disabled={busy} aria-invalid={problem !== null} data-foco={found.length > 0 ? undefined : ""} onChange={(event) => { setProblem(null); setFound([]); setPlate(event.target.value.toUpperCase()); }} />
            </label>
            {problem ? <p className="quitacao__erro" role="alert">{problem}</p> : null}
          </section>
          <section className="quitacao__coluna">
            {found.length > 0 ? (
              <>
                <h3>{found.length === 1 ? "É este veículo?" : "Qual é o veículo?"}</h3>
                <div className="cx-achados">
                  {found.map((item, index) => (
                    <button key={item.id} type="button" className="caixa-patio__cartao" disabled={busy} data-foco={index === 0 ? "" : undefined} onClick={() => void exclusive(() => openSettlement(item.id))}>
                      <span className="caixa-patio__dados">
                        <strong className="caixa-patio__estado">{[item.vehiclePlate ?? "Sem placa", item.vehicleBrand, item.vehicleModel, item.vehicleColor].filter(Boolean).join(" ")}</strong>
                        <span className="caixa-patio__detalhe">{[item.statusLabel, item.yardId ? yardNames.get(item.yardId) : null].filter(Boolean).join(", ")}</span>
                      </span>
                    </button>
                  ))}
                </div>
                {found.length === MAX_FOUND ? <p className="quitacao__ajuda">Há mais veículos parecidos. Digite a placa inteira.</p> : null}
              </>
            ) : (
              <p className="quitacao__ajuda">O valor a receber já vem calculado. Dinheiro pede o caixa aberto; Pix, cartão, transferência e boleto, não.</p>
            )}
          </section>
        </div>
        <footer className="quitacao__rodape">
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Voltar</Button>
          <Button type="submit" disabled={busy}>{busy ? "Procurando…" : "Procurar"}</Button>
        </footer>
      </form>
    </CaixaJanela>
  );
}

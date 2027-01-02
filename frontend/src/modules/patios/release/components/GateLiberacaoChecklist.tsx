import { StatePanel } from "../../../../components/patterns";
import { ArrowRight, CheckCircle2, Clock, ShieldCheck } from "lucide-react";
import type { CSSProperties } from "react";
import { useEffect, useRef, useState } from "react";

import { DenseExpandableRow } from "../../../../components/dense-list";
import { FilterChip } from "../../../../components/patterns";
import { Alert, Button, Card } from "../../../../components/ui";
import { isConsumeEnabled, isGatePending, pendingGateCount } from "../release.adapter";
import type { ReleaseGateKey, ReleaseGatePrecondition, ReleaseSection } from "../release.types";

// Em coluna estreita (aparência C da ficha em janela pequena) o motivo sai da linha e fica só no detalhe: sem isso o
// nome da pré-condição apareceria cortado.
const COMPACT_WIDTH = 600;
function useCompact() {
  const ref = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    if (!ref.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setCompact(entry.contentRect.width > 0 && entry.contentRect.width < COMPACT_WIDTH));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return { ref, compact };
}

const OK_PILL: CSSProperties = { background: "var(--ps-ok-fundo)", color: "var(--ps-ok)" };
const HIDDEN_PILL: CSSProperties = { background: "var(--surface-panel-muted)", color: "var(--text-strong)" };
const HIDDEN_AMOUNTS_TEXT = "O seu perfil não vê os valores. Quem tem esse acesso confere os débitos.";
const PENDING_PILL: CSSProperties = { background: "var(--ps-aviso-fundo)", color: "var(--ps-aviso)" };

// §11 — as pré-condições em linhas de uma altura que abrem o motivo e o caminho até a seção (uma aberta por vez).
// Espelho de guardReleaseGate; o botão "Concluir liberação" fica FORA das linhas e só habilita com TODAS atendidas —
// filtrar a lista não muda o que ela exige. A UI é hint, o backend RE-VERIFICA sob lock.
export function GateLiberacaoChecklist({
  preconditions,
  canConsume,
  busy,
  consuming = false,
  error,
  onConsume,
  onlyPending = false,
  onClearFilter,
  onGoTo,
}: {
  readonly preconditions: readonly ReleaseGatePrecondition[];
  readonly canConsume: boolean;
  readonly busy: boolean;
  /** Só enquanto a própria conclusão está sendo enviada: salvar outro item apenas apaga o botão. */
  readonly consuming?: boolean;
  readonly error: string | null;
  readonly onConsume: () => void;
  readonly onlyPending?: boolean;
  readonly onClearFilter?: () => void;
  readonly onGoTo?: (section: ReleaseSection) => void;
}) {
  const [expandedKey, setExpandedKey] = useState<ReleaseGateKey | null>(null);
  const { ref, compact } = useCompact();
  const enabled = isConsumeEnabled(preconditions);
  const pending = pendingGateCount(preconditions);
  const advisory = preconditions.filter((item) => item.advisory && isGatePending(item)).map((item) => item.label.toLocaleLowerCase("pt-BR"));
  const visible = onlyPending ? preconditions.filter(isGatePending) : preconditions;

  return (
    <Card title="Pré-condições da liberação">
      {error ? (
        <div role="alert" style={{ marginBottom: "var(--space-12)" }}>
          <Alert title="Não foi possível concluir a liberação" tone="danger">
            {error}
          </Alert>
        </div>
      ) : null}

      <div ref={ref} />
      <FilterChip label={onlyPending ? "só pendentes" : null} onClear={() => onClearFilter?.()} />

      {visible.length === 0 ? (
        <StatePanel tone="empty" title="Nenhuma pendência" detail={enabled ? "Todas as pré-condições estão atendidas." : HIDDEN_AMOUNTS_TEXT} />
      ) : (
        <table className="pat-ab-table" aria-label="Pré-condições da liberação">
          <colgroup>
            <col style={compact ? undefined : { width: "36%" }} />
            {compact ? null : <col />}
            <col style={{ width: 108 }} />
            <col style={{ width: 38 }} />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Pré-condição</th>
              {compact ? null : <th scope="col">Motivo</th>}
              <th scope="col">Situação</th>
              <th scope="col">
                <span className="sr-only">Abrir detalhe</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {visible.map((item) => (
              <DenseExpandableRow
                key={item.key}
                rowKey={item.key}
                expanded={expandedKey === item.key}
                colSpan={compact ? 3 : 4}
                onToggle={() => setExpandedKey((current) => (current === item.key ? null : item.key))}
                cells={[
                  {
                    key: "label",
                    title: item.label,
                    content: (
                      <>
                        {item.satisfied ? (
                          <CheckCircle2 size={16} aria-hidden color="var(--tela-ok-medio)" style={{ verticalAlign: "middle", marginRight: 8 }} />
                        ) : (
                          <Clock size={16} aria-hidden color="var(--tela-aviso)" style={{ verticalAlign: "middle", marginRight: 8 }} />
                        )}
                        <strong style={{ color: "var(--text-strong)" }}>{item.label}</strong>
                      </>
                    ),
                  },
                  ...(compact ? [] : [{ key: "detail", content: item.detail, title: item.detail }]),
                  { key: "status", content: <span className="pat-pill" style={item.satisfied ? OK_PILL : item.hidden ? HIDDEN_PILL : PENDING_PILL}>{item.satisfied ? "OK" : item.hidden ? "Sem acesso" : "Pendente"}</span> },
                ]}
                detail={
                  <div className="pat-ab-detail-content">
                    <p style={{ margin: 0, fontSize: "var(--text-sm)" }}>{compact ? `${item.label}: ${item.detail}` : item.detail}</p>
                    {/* As restrições ficam na ficha, fora deste painel (e, na B e na C, em outra aba): o texto diz onde. */}
                    {onGoTo && item.section !== "restricoes" ? (
                      <div className="pat-ab-detail-actions">
                        <Button type="button" size="sm" variant="secondary" onClick={() => onGoTo(item.section)} aria-label={`Ir para a seção: ${item.label}`}>
                          Ir para a seção <ArrowRight size={14} aria-hidden />
                        </Button>
                      </div>
                    ) : null}
                  </div>
                }
              />
            ))}
          </tbody>
        </table>
      )}

      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "var(--space-12)", marginTop: "var(--space-12)" }}>
        <p role="status" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--text-secondary)" }}>
          {enabled && error
            ? "O servidor recusou a conclusão. Veja o motivo no alto deste cartão."
            : enabled
              ? advisory.length > 0
                ? `A liberação pode ser concluída. Ainda falta informar: ${advisory.join("; ")}.`
                : "Todas as pré-condições estão satisfeitas. A liberação pode ser concluída."
              : pending === 0
                ? HIDDEN_AMOUNTS_TEXT
                : `${pending} ${pending === 1 ? "pré-condição pendente" : "pré-condições pendentes"} na lista. Resolva esses itens para concluir a liberação.${advisory.length > 0 ? ` A falta de ${advisory.join("; ")} não impede a conclusão.` : ""}`}
        </p>
        {canConsume ? (
          <Button type="button" onClick={onConsume} disabled={!enabled || busy} aria-label="Concluir liberação">
            <ShieldCheck size={15} aria-hidden /> {consuming ? "Concluindo…" : "Concluir liberação"}
          </Button>
        ) : null}
      </div>
      {canConsume ? null : (
        <StatePanel tone="empty" title="Somente leitura"
          detail="Você não tem permissão para concluir a liberação. As pré-condições acima são exibidas apenas para acompanhamento." />
      )}
    </Card>
  );
}

export default GateLiberacaoChecklist;

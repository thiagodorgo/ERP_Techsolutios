import { useCallback, useEffect, useRef, useState } from "react";

import { DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { DetailProp, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Chip, Skeleton } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { formatPayoutDay, formatPayoutPercentage, getYardItemRuleExample, listPayoutRuleHistory } from "../payout-rules.service";
import type { PayoutRuleExample, PayoutRuleVersion } from "../payout-rules.types";
import type { YardsApiContext } from "../yards.types";

import { RuleExample } from "./PayoutRuleExample";

// B-LEG-M05-10 (F3) — as versões da regra de repasse: qual percentual valeu, de quando até quando, quem confirmou e por
// quê. Só leitura; a lista é a do servidor, da mais nova para a mais antiga.

export function PayoutRuleHistory({ yardId, timezone, context }: { readonly yardId: string; readonly timezone: string; readonly context: YardsApiContext }) {
  const [versions, setVersions] = useState<readonly PayoutRuleVersion[] | null>(null);
  const [failure, setFailure] = useState<"error" | "forbidden" | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const request = useRef(0);

  const load = useCallback(async () => {
    const current = ++request.current;
    setFailure(null);
    try {
      const found = await listPayoutRuleHistory(context, yardId);
      if (request.current === current) setVersions(found);
    } catch (error) {
      if (request.current === current) setFailure(error instanceof ApiError && error.status === 403 ? "forbidden" : "error");
    }
  }, [context, yardId]);

  useEffect(() => {
    void load();
    return () => {
      request.current += 1;
    };
  }, [load]);

  if (failure === "forbidden") return <StatePanel tone="forbidden" embedded title="Acesso não permitido" detail="O seu acesso não inclui o histórico deste pátio." />;
  if (failure) return <StatePanel tone="error" embedded title="Não foi possível carregar o histórico" detail="As outras informações do repasse continuam valendo." actions={<StatePanelAction label="Tentar de novo" onClick={() => void load()} />} />;
  if (!versions) return <Skeleton lines={3} />;
  if (versions.length === 0) return <StatePanel tone="empty" embedded title="Nenhuma versão ainda" detail="A primeira aparece aqui quando a regra deste pátio entrar em vigor." />;

  const columns: DenseColumn<PayoutRuleVersion>[] = [
    { key: "since", header: "Desde", width: "17%", tabular: true, render: (item) => <strong>{formatPayoutDay(item.effectiveFrom, timezone)}</strong> },
    { key: "until", header: "Até", width: "17%", tabular: true, render: (item) => (item.inForce ? "Hoje" : formatPayoutDay(item.effectiveTo, timezone)) },
    { key: "share", header: "Repasse", render: describeParts },
    { key: "reach", header: "Vale para", width: "21%", render: reachOf },
    { key: "status", header: "Situação", width: "18%", render: (item) => <Chip tone={item.inForce ? "success" : "default"}>{item.inForce ? "Em vigor" : "Encerrada"}</Chip> },
  ];

  return (
    <div className="rp-lista">
      <DenseTable
        rows={[...versions]}
        keyForRow={(item) => item.id}
        columns={columns}
        sort={null}
        onSort={() => undefined}
        expandedKey={expanded}
        onRowClick={(item) => setExpanded((current) => (current === item.id ? null : item.id))}
        cellTitle={(item, column) => (column === "share" ? describeParts(item) : column === "reach" ? reachOf(item) : undefined)}
        renderDetail={(item) => (
          <div className="pat-ab-detail-content">
            <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
              <div className="pat-ab-detail-col">
                {item.parts.map((part) => <DetailProp key={part.recipientId} label={part.recipientName}>{formatPayoutPercentage(part.percentage)}</DetailProp>)}
                {item.yardPercentage !== null ? <DetailProp label="Percentual do pátio">{formatPayoutPercentage(item.yardPercentage)}</DetailProp> : null}
                <DetailProp label="Vale para">{reachOf(item)}</DetailProp>
              </div>
              <div className="pat-ab-detail-col">
                <DetailProp label="Versão">{item.version}</DetailProp>
                <DetailProp label="Confirmada por">{item.confirmedBy ?? "Não informado"}</DetailProp>
                <DetailProp label="Confirmada em">{formatPayoutDay(item.confirmedAt, timezone)}</DetailProp>
                <DetailProp label="Motivo">{item.reason}</DetailProp>
              </div>
            </div>
            {item.inForce && item.itemScope ? (
              <ItemRuleExample key={item.id} item={item} yardId={yardId} context={context} />
            ) : null}
          </div>
        )}
      />
    </div>
  );
}

function ItemRuleExample({ item, yardId, context }: { readonly item: PayoutRuleVersion; readonly yardId: string; readonly context: YardsApiContext }) {
  const [example, setExample] = useState<PayoutRuleExample | null | undefined>(undefined);
  const [failure, setFailure] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    setExample(undefined);
    setFailure(false);
    void getYardItemRuleExample(context, yardId, item, request.signal).then(
      (result) => { if (!request.signal.aborted) setExample(result); },
      () => { if (!request.signal.aborted) setFailure(true); },
    );
    return () => request.abort();
  }, [attempt, context, item, yardId]);

  if (failure) return <StatePanel tone="error" embedded title="Não foi possível carregar o exemplo" detail="Tente novamente para consultar a regra deste item."
    actions={<StatePanelAction label="Tentar de novo" onClick={() => setAttempt((current) => current + 1)} />} />;
  if (example === undefined) return <Skeleton lines={2} />;
  return example ? <RuleExample example={example} /> : (
    <p className="rp-nota">Esta regra de item não vale no pagamento por Pix: o Pix paga pela regra geral do pátio.</p>
  );
}

const reachOf = (item: PayoutRuleVersion) => (item.forItem ? item.itemName ?? "Um item" : "O pátio todo");
const describeParts = (item: PayoutRuleVersion) => item.parts.map((part) => `${part.recipientName} ${formatPayoutPercentage(part.percentage)}`).join(" · ");

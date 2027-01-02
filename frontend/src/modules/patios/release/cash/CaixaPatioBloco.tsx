import { AlertTriangle, ChevronRight, LockKeyhole, Wallet } from "lucide-react";
import { useMemo, useState } from "react";

import { Alert, Button, Card, EmptyState, Select, Skeleton } from "../../../../components/ui";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { formatMoney } from "../../charges/charges.adapter";
import { YardFormModal } from "../../yards/components/YardFormModal";
import { getYard } from "../../yards/yards.service";
import type { YardItem } from "../../yards/yards.types";
import type { ReleaseApiContext } from "../release.types";
import { CaixaPatioModal } from "./CaixaPatioModal";
import { cashDay, cashMoment, cashRefusalMessage, isOtherDay } from "./yard-cash-session.adapter";
import type { YardCashLine } from "./yard-cash-session.types";
import { useYardCashBoard, type CashNotice } from "./useYardCashSession";

// B-FECHA-BALCAO-QUITACAO-TELA (C1b) — "Caixa do pátio", no alto de Liberações: quem quita no balcão abre, confere e
// fecha o caixa do pátio dele. Tela-modelo: `LiberacoesPage` e o pop-up da quitação. As duas chaves são as da quitação;
// sem elas o bloco não existe e o servidor não é chamado.

/** Até este número de pátios, um cartão para cada; acima dele, um seletor. */
const MAX_CARDS = 3;

function CashCard({ line, onOpen, onComplete }: { readonly line: YardCashLine; readonly onOpen: () => void; readonly onComplete?: () => void }) {
  const { current, problem } = line;
  const now = new Date();
  // Conta com problema não impede fechar o caixa que já está aberto.
  if (current === null && problem !== null) {
    return (
      <div className="caixa-patio__cartao caixa-patio__cartao--parado" data-caixa={problem}>
        <AlertTriangle size={18} aria-hidden />
        <span className="caixa-patio__dados">
          <span className="caixa-patio__patio">{line.yardName}</span>
          <span className="caixa-patio__detalhe">{cashRefusalMessage(problem, 422)}</span>
        </span>
        {onComplete && (problem === "yard_account_missing" || problem === "yard_account_inactive") ? (
          <Button type="button" size="sm" variant="secondary" onClick={onComplete}>
            Completar pátio agora
          </Button>
        ) : null}
      </div>
    );
  }
  return (
    <button type="button" className="caixa-patio__cartao" data-caixa={current ? "aberto" : "fechado"} onClick={onOpen}>
      {current ? <Wallet size={18} aria-hidden /> : <LockKeyhole size={18} aria-hidden />}
      <span className="caixa-patio__dados">
        <span className="caixa-patio__patio" title={line.yardName}>
          {line.yardName}
        </span>
        <strong className="caixa-patio__estado">{current ? `Aberto por ${current.openedBy} ${cashMoment(current.openedAt, now)}` : "Caixa fechado"}</strong>
        {current ? (
          <span className="caixa-patio__detalhe caixa-patio__valores">
            <span>
              Quitações em dinheiro: <b>{formatMoney(current.received)}</b>
            </span>
            <span>
              Esperado agora: <b>{formatMoney(current.expected)}</b>
            </span>
          </span>
        ) : (
          <span className="caixa-patio__detalhe">Para receber em dinheiro, abra o caixa.</span>
        )}
        {current && isOtherDay(current.openedAt, now) ? <span className="caixa-patio__aviso">{`Aberto desde ${cashDay(current.openedAt)}. Feche e abra um novo.`}</span> : null}
      </span>
      <span className="caixa-patio__acao">
        {current ? "Conferir e fechar" : "Abrir caixa"} <ChevronRight size={16} aria-hidden />
      </span>
    </button>
  );
}

function CaixaPatioQuadro({ context }: { readonly context: ReleaseApiContext }) {
  const { lines, error, refresh } = useYardCashBoard(context, true);
  const [chosenYard, setChosenYard] = useState("");
  const [opened, setOpened] = useState<YardCashLine | null>(null);
  const [notice, setNotice] = useState<CashNotice | null>(null);
  // B-CADSEM (F16) — completar o cadastro do pátio daqui mesmo e voltar ao caixa.
  const { can } = usePermissions();
  const [completing, setCompleting] = useState<YardItem | null>(null);
  const [completeError, setCompleteError] = useState(false);
  async function completeYard(yardId: string) {
    setCompleteError(false);
    const yard = await getYard(context, yardId).catch(() => null);
    if (yard) setCompleting(yard);
    else setCompleteError(true);
  }

  const many = lines !== null && lines.length > MAX_CARDS;
  // Com muitos pátios, começa por um que tenha caixa aberto: é o que pede conferência.
  const chosen = many ? (lines.find((line) => line.yardId === chosenYard) ?? lines.find((line) => line.current !== null) ?? lines[0]!) : null;
  const shown = chosen ? [chosen] : (lines ?? []);

  return (
    <div className="caixa-patio" data-caixa-patio="">
      <Card
        title="Caixa do pátio"
        action={
          chosen ? (
            <Select label="Pátio" value={chosen.yardId} onChange={(event) => setChosenYard(event.target.value)}>
              {lines!.map((line) => (
                <option key={line.yardId} value={line.yardId}>
                  {`${line.yardName}${line.current ? " (aberto)" : ""}`}
                </option>
              ))}
            </Select>
          ) : undefined
        }
      >
        {notice ? <div role="status"><Alert title={notice.title} tone={notice.tone}>{notice.text}</Alert></div> : null}
        {error ? (
          <Alert title="Não foi possível conferir o caixa" tone="warning">
            {error.text}{" "}
            {error.retryable ? (
              <Button type="button" size="sm" variant="secondary" onClick={() => void refresh()}>
                Tentar de novo
              </Button>
            ) : null}
          </Alert>
        ) : lines === null ? (
          <Skeleton lines={2} />
        ) : lines.length === 0 ? (
          <EmptyState title="Nenhum pátio para você abrir o caixa" detail="Peça ao gestor para incluir o seu pátio no seu acesso." />
        ) : (
          <div className="caixa-patio__cartoes">
            {shown.map((line) => (
              <CashCard key={line.yardId} line={line} onOpen={() => { setNotice(null); setOpened(line); }} onComplete={can("yard:update") ? () => void completeYard(line.yardId) : undefined} />
            ))}
          </div>
        )}
        {completeError ? (
          <Alert title="Não foi possível abrir o cadastro do pátio" tone="warning">
            Tente de novo em instantes.
          </Alert>
        ) : null}
      </Card>
      {completing ? (
        <YardFormModal
          key={completing.id}
          yard={completing}
          context={context}
          onClose={() => setCompleting(null)}
          onSaved={() => {
            setCompleting(null);
            void refresh();
          }}
        />
      ) : null}
      {opened ? <CaixaPatioModal key={`${opened.yardId}:${opened.current?.id ?? ""}`} context={context} line={opened} onChanged={() => void refresh()} onOpened={(next) => { setOpened(null); setNotice(next); }} onClose={() => setOpened(null)} /> : null}
    </div>
  );
}

export function CaixaPatioBloco() {
  const { can } = usePermissions();
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const canOperateCash = can("charging:settle") && can("screen:impound_settlement"); // CASH_GATE

  const context = useMemo<ReleaseApiContext>(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );

  if (!canOperateCash || !activeContext) return null;
  return <CaixaPatioQuadro key={activeContext.tenantId} context={context} />;
}

export default CaixaPatioBloco;

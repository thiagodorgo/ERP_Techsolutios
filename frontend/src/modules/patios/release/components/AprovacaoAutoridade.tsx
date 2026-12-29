import { ShieldCheck } from "lucide-react";
import type { CSSProperties } from "react";

import { Alert, Badge, Card } from "../../../../components/ui";
import { formatDateTime } from "../../processes/processes.adapter";
import type { ApproveInput, ReleaseApiContext, ReleaseDto, UndoApprovalInput } from "../release.types";
import { DesfazerAutorizacao } from "./DesfazerAutorizacao";
import { DocumentoDaLiberacao } from "./DocumentoDaLiberacao";

// Ato da autoridade solicitante (release:approve) — idempotente. §2.8: o selo mostra SÓ o instante do ato ("Autorizada
// em…") — a referência/nota do ato (texto sensível) renderiza APENAS no comprovante art. 24.
// White-label: "autoridade solicitante", NUNCA "polícia".
const sealBox: CSSProperties = { display: "flex", alignItems: "center", gap: 10, padding: 12, borderRadius: 8, background: "var(--tela-ok-fundo)", border: "1px solid var(--tela-ok-borda)", marginBottom: 12, flexWrap: "wrap" };
const hint: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", margin: "0 0 12px" };

export function AprovacaoAutoridade({
  release,
  processId,
  context,
  canApprove,
  canAttach,
  busy,
  error,
  undoError,
  undoRefused,
  carrierWarning = null,
  onAttached,
  onApprove,
  onUndoOpen,
  onUndo,
}: {
  readonly release: ReleaseDto;
  readonly processId: string;
  readonly context: ReleaseApiContext;
  readonly canApprove: boolean;
  readonly canAttach: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly undoError: string | null;
  readonly undoRefused: boolean;
  /** B-LEG-M01-06b — reboque recusado: avisa, não impede (o servidor também não impede; quem trava é a conclusão). */
  readonly carrierWarning?: string | null;
  readonly onAttached: () => Promise<unknown>;
  readonly onApprove: (input: ApproveInput) => void;
  readonly onUndoOpen: () => void;
  readonly onUndo: (input: UndoApprovalInput) => void;
}) {
  const approved = Boolean(release.authorityApprovedAt);
  const approval = release.approval ?? null;
  // Só é "da autoridade" o ato que foi dela. Sem autorização, ou dada por dentro, o cartão fala da saída.
  const byAuthority = approved && !release.approvalUndo;
  const canUndo = Boolean(release.authorityApprovedAt && release.approvalUndo?.allowed);

  return (
    <Card title={byAuthority ? "Autorização da autoridade" : "Autorização da saída"}>
      {error ? (
        <div role="alert">
          <Alert title="Não foi possível registrar a autorização" tone="danger">
            {error}
          </Alert>
        </div>
      ) : null}

      {undoError && !canUndo ? (
        <div role="alert">
          <Alert title="A autorização não foi desfeita" tone="danger">
            {undoError}
          </Alert>
        </div>
      ) : null}

      {carrierWarning ? (
        <div style={{ marginBottom: "var(--space-12)" }}>
          <Alert title={carrierWarning} tone="warning">
            Dá para registrar o ato agora, mas a liberação só conclui com o reboque resolvido em "Como o veículo sai".
          </Alert>
        </div>
      ) : null}

      {approved ? (
        <>
          <div style={sealBox}>
            <ShieldCheck size={18} aria-hidden color="var(--tela-ok-medio)" />
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <strong style={{ fontSize: 14, color: "var(--tela-ok-forte)" }}>Autorização registrada</strong>
              <span style={{ fontSize: 12, color: "var(--tela-texto-2)" }}>{byAuthority ? "Autorizada pela autoridade solicitante em " : "Autorizada em "}{formatDateTime(release.authorityApprovedAt)}.</span>
            </div>
            <Badge tone="success">Autorizada</Badge>
            {release.approvedWithoutDocument ? <Badge tone="warning">Autorizada sem documento, antes da regra</Badge> : null}
            {release.approvedBySamePerson ? <Badge tone="warning">Conferida e autorizada pela mesma pessoa</Badge> : null}
          </div>
          {approval?.samePersonReason ? (
            <p style={hint}>
              <strong>Motivo:</strong> {approval.samePersonReason}
            </p>
          ) : null}
          {canUndo ? (
            <DesfazerAutorizacao key={release.authorityApprovedAt} approvedAt={release.authorityApprovedAt!} busy={busy} error={undoError} refused={undoRefused} onOpen={onUndoOpen} onUndo={onUndo} />
          ) : null}
        </>
      ) : canApprove && approval ? (
        <>
          <p style={hint}>A saída só é autorizada com o documento guardado e o número dele. Depois de autorizada, o documento não pode ser apagado.</p>
          <DocumentoDaLiberacao processId={processId} context={context} approval={approval} canAttach={canAttach} busy={busy} onAttached={onAttached} onApprove={onApprove} />
        </>
      ) : (
        <p style={hint}>
          {canApprove
            ? "Aguardando a autorização. Você consulta este veículo, mas só autoriza a saída nos pátios em que trabalha."
            : "Aguardando a autorização da autoridade solicitante (você não tem permissão para registrá-la)."}
        </p>
      )}
    </Card>
  );
}

export default AprovacaoAutoridade;

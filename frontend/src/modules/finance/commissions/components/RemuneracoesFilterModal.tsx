import { useMemo, useState } from "react";

import { Button, Input, Modal, Select } from "../../../../components/ui";
import type { OperatorProfileItem } from "../../../registry/operator-profiles/operator-profiles.types";
import type { ConferenceProfessional } from "../commissions.types";

// Ω4C PR-10 (D-Ω4C-REM-MODAL, RN-REM-08) — filtro-modal-ao-entrar, EXCLUSIVO da tela Remunerações (as demais
// telas mantêm o filtro padrão do ERP). Ao abrir a página, este modal pede Período + Profissional antes de
// carregar a conferência — fidelidade COMPORTAMENTAL ao AutEM (ANALISE:234), não visual. §3 PT-BR
// "Profissional/Período"; §2.8: o select lista Profissionais só por NOME (nunca CNH).

export type ProfilesReading = "loading" | "ready" | "failed" | "refused";

export function RemuneracoesFilterModal({
  open,
  operatorProfiles,
  profilesReading,
  onRetryProfiles,
  initialFrom,
  initialTo,
  initialProfileId,
  onClose,
  onConfirm,
}: {
  readonly open: boolean;
  readonly operatorProfiles: readonly OperatorProfileItem[];
  readonly profilesReading: ProfilesReading;
  readonly onRetryProfiles: () => void;
  readonly initialFrom: string;
  readonly initialTo: string;
  readonly initialProfileId: string;
  readonly onClose: () => void;
  readonly onConfirm: (selection: { from: string; to: string; professional: ConferenceProfessional }) => void;
}) {
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  const [profileId, setProfileId] = useState(initialProfileId);

  const selectedProfile = useMemo(
    () => operatorProfiles.find((profile) => profile.id === profileId) ?? null,
    [operatorProfiles, profileId],
  );

  // §7 sem profissional válido → confirmação bloqueada (o profissional é obrigatório).
  const canConfirm = Boolean(selectedProfile && selectedProfile.userId);

  function handleConfirm() {
    if (!selectedProfile || !selectedProfile.userId) return;
    onConfirm({
      from,
      to,
      professional: {
        profileId: selectedProfile.id,
        userId: selectedProfile.userId,
        name: selectedProfile.fullName?.trim() || "Profissional",
      },
    });
  }

  return (
    <Modal title="Conferir remunerações" open={open} onClose={onClose}>
      <p className="remuneracoes__texto-secundario">Selecione o período e o profissional para conferir e liquidar as remunerações.</p>

      <div style={{ marginTop: "var(--space-14)" }}>
        <div className="remuneracao-filtros__secao">
          <span className="remuneracao-filtros__titulo">Período</span>
          <div className="remuneracao-filtros__periodo">
            <div className="remuneracao-filtros__data">
              <Input label="De" type="date" value={from} onChange={(event) => setFrom(event.target.value)} aria-label="Início do período" />
            </div>
            <div className="remuneracao-filtros__data">
              <Input label="Até" type="date" value={to} onChange={(event) => setTo(event.target.value)} aria-label="Fim do período" />
            </div>
          </div>
        </div>

        <div className="remuneracao-filtros__secao">
          <span className="remuneracao-filtros__titulo">Profissional</span>
          <Select
            label="Profissional"
            value={profileId}
            onChange={(event) => setProfileId(event.target.value)}
            aria-label="Selecionar profissional"
          >
            <option value="">Selecione um profissional…</option>
            {operatorProfiles.map((profile) => (
              <option key={profile.id} value={profile.id}>
                {profile.fullName?.trim() || "Profissional"}
              </option>
            ))}
          </Select>
          {profilesReading === "failed" ? (
            <div role="alert">
              <span className="remuneracoes__texto-secundario">Não foi possível carregar os profissionais.</span>{" "}
              <Button type="button" size="sm" variant="ghost" onClick={onRetryProfiles}>
                Tentar de novo
              </Button>
            </div>
          ) : profilesReading === "refused" ? (
            <span className="remuneracoes__texto-secundario">Seu perfil não permite escolher o profissional.</span>
          ) : profilesReading === "ready" && operatorProfiles.length === 0 ? (
            <span className="remuneracoes__texto-secundario">Nenhum profissional ativo nesta organização.</span>
          ) : null}
        </div>
      </div>

      <footer className="remuneracoes__rodape">
        <Button type="button" variant="ghost" onClick={onClose}>
          Voltar
        </Button>
        <Button type="button" onClick={handleConfirm} disabled={!canConfirm}>
          Confirmar
        </Button>
      </footer>
    </Modal>
  );
}

export default RemuneracoesFilterModal;

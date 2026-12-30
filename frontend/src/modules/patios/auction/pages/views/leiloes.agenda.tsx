import { CalendarDays, FileText, Gavel } from "lucide-react";

import { Chip } from "../../../../../components/ui";
import { auctionClassificationTone, computeAuctionSituation } from "../../auction.adapter";
import { SituationChip, formatDateBr } from "./leiloes.shared";
import type { LeiloesViewModel } from "./leiloes.view-model";

// B-LEG-M06-01 (01c) / B-CONFIGURACOES-USUARIO (F7) — o próximo leilão e a agenda do mês (vindos da antiga aparência C).

export function NextEventCard({ model }: { readonly model: LeiloesViewModel }) {
  const next = model.summary?.nextEvent ?? null;
  if (!next) {
    return (
      <section className="leiloes-side-card" aria-label="Próximo leilão">
        <h2 className="leiloes-side-card__tit"><Gavel size={14} aria-hidden="true" /> Próximo leilão</h2>
        <p className="leiloes-side-card__vazio">Nenhum leilão ativo à frente.</p>
      </section>
    );
  }
  const situation = computeAuctionSituation(next.status, next.auctionOn, model.today);
  return (
    <section className="leiloes-side-card" aria-label="Próximo leilão">
      <h2 className="leiloes-side-card__tit"><Gavel size={14} aria-hidden="true" /> Próximo leilão</h2>
      <p className="leiloes-side-card__nome">{next.name}</p>
      <p className="leiloes-side-card__data"><CalendarDays size={13} aria-hidden="true" /> {formatDateBr(next.auctionOn)}</p>
      <div className="leiloes-side-card__meta">
        <SituationChip item={{ ...PLACEHOLDER_ITEM, status: next.status, auctionOn: next.auctionOn }} today={model.today} />
        {next.classification ? <Chip tone={auctionClassificationTone(next.classification)}>{classificationShort(next.classification)}</Chip> : null}
        <span className="leiloes-side-card__n">{typeof next.lotCount === "number" ? `${next.lotCount} veículos` : "— veículos"}</span>
      </div>
      {next.edictOn ? <p className="leiloes-side-card__edital"><FileText size={13} aria-hidden="true" /> Edital em {formatDateBr(next.edictOn)}</p> : null}
      <span className="leiloes-side-card__situ-sr">{situation}</span>
    </section>
  );
}

export function MiniCalendar({ model }: { readonly model: LeiloesViewModel }) {
  const days = (model.summary?.calendar.days ?? []).filter((day) => day.auctions > 0 || day.edicts > 0);
  return (
    <section className="leiloes-cal" aria-label="Calendário do mês">
      <h2 className="leiloes-side-card__tit"><CalendarDays size={14} aria-hidden="true" /> Agenda do mês</h2>
      {days.length === 0 ? (
        <p className="leiloes-side-card__vazio">Nenhum leilão ou edital marcado neste mês.</p>
      ) : (
        <ul className="leiloes-cal__list">
          {days.map((day) => (
            <li key={day.date}>
              <button
                type="button"
                className="leiloes-cal__day"
                aria-pressed={model.filter?.key === `dia-${day.date}`}
                onClick={() => model.onFilter({ key: `dia-${day.date}`, label: `Leilões de ${formatDateBr(day.date)}`, filters: { onDate: day.date } })}
              >
                <span className="leiloes-cal__d">{formatDateBr(day.date)}</span>
                <span className="leiloes-cal__tags">
                  {day.auctions > 0 ? <Chip tone="info">{day.auctions} {day.auctions === 1 ? "leilão" : "leilões"}</Chip> : null}
                  {day.edicts > 0 ? <Chip tone="warning">{day.edicts} {day.edicts === 1 ? "edital" : "editais"}</Chip> : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function classificationShort(classification: "CONSERVED" | "SCRAP" | "UNRECOVERABLE"): string {
  if (classification === "CONSERVED") return "Conservado";
  if (classification === "SCRAP") return "Sucata";
  return "Inservível";
}

// Só os dois campos que `SituationChip`/`computeAuctionSituation` leem; o resto nunca é tocado pelo selo.
const PLACEHOLDER_ITEM = {
  id: "",
  branchId: null,
  branchName: null,
  name: "",
  auctionOn: "",
  edictOn: null,
  classification: null,
  classificationLabel: null,
  legacyClassificationLabel: null,
  classificationPending: false,
  status: "DRAFT" as const,
  version: 1,
  publishedAt: null,
  cancelledAt: null,
  cancelledReason: null,
  createdAt: "",
  updatedAt: "",
  lotCount: null,
};

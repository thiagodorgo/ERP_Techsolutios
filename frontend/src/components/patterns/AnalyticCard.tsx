import type { ReactNode } from "react";

/** Cartão da faixa analítica, com título e indicação do universo dos dados. */
export function AnalyticCard({ title, hint, className, children }: { readonly title: string; readonly hint?: string; readonly className?: string; readonly children: ReactNode }) {
  return (
    <article className={className ? `pat-an-card ${className}` : "pat-an-card"}>
      <div className="pat-an-card__title">
        <span>{title}</span>
        {hint ? <small>{hint}</small> : null}
      </div>
      {children}
    </article>
  );
}

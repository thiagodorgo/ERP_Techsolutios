import { useEffect, useState } from "react";

import { getServiceItem } from "../registry/service-catalog/service-catalog.service";
import type { ServiceCatalogApiContext } from "../registry/service-catalog/service-catalog.types";

export type ServiceVehicleDeclaration = {
  /** Enquanto o cadastro não responde, a janela não envia. */
  readonly loading: boolean;
  /** `null`: o cadastro não diz (ou não deu para ler) e a tela pergunta. */
  readonly declared: boolean | null;
};

/** O que o cadastro do serviço diz sobre veículo. Resposta atrasada de outro serviço ou organização não vale. */
export function useServiceVehicleDeclaration(context: ServiceCatalogApiContext, serviceId: string | null | undefined): ServiceVehicleDeclaration {
  const key = serviceId ? `${context.tenantId ?? ""}:${serviceId}` : null;
  const [read, setRead] = useState<{ readonly key: string; readonly declared: boolean | null } | null>(null);

  useEffect(() => {
    if (!key || !serviceId) return;
    let active = true;
    getServiceItem(context, serviceId).then(
      (item) => {
        if (active) setRead({ key, declared: item?.isVehicleService ?? null });
      },
      () => {
        if (active) setRead({ key, declared: null });
      },
    );
    return () => {
      active = false;
    };
    // `context` é recriado a cada render por quem chama; a chave já separa organização e serviço.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (!key) return { loading: false, declared: null };
  return read?.key === key ? { loading: false, declared: read.declared } : { loading: true, declared: null };
}

import { useEffect, useState } from "react";

import { getServiceItem } from "../registry/service-catalog/service-catalog.service";
import type { ServiceCatalogApiContext } from "../registry/service-catalog/service-catalog.types";
import { listWorkOrderServiceOptions, usesServiceOptions } from "./service-options.service";

export type ServiceVehicleDeclaration = {
  /** Enquanto o cadastro não responde, a janela não envia. */
  readonly loading: boolean;
  /** `null`: o cadastro não diz (ou não deu para ler) e a tela pergunta. */
  readonly declared: boolean | null;
};

async function readDeclaration(context: ServiceCatalogApiContext, serviceId: string): Promise<boolean | null> {
  if (usesServiceOptions(context)) {
    const { items } = await listWorkOrderServiceOptions(context);
    const option = items.find((item) => item.id === serviceId);
    if (option) return option.isVehicleService;
  }
  // Serviço desativado não está nas opções: só o cadastro responde por ele.
  return (await getServiceItem(context, serviceId))?.isVehicleService ?? null;
}

/** O que o cadastro do serviço diz sobre veículo. Resposta atrasada de outro serviço ou organização não vale. */
export function useServiceVehicleDeclaration(context: ServiceCatalogApiContext, serviceId: string | null | undefined): ServiceVehicleDeclaration {
  const key = serviceId ? `${context.tenantId ?? ""}:${serviceId}` : null;
  const [read, setRead] = useState<{ readonly key: string; readonly declared: boolean | null } | null>(null);

  useEffect(() => {
    if (!key || !serviceId) return;
    let active = true;
    readDeclaration(context, serviceId).then(
      (declared) => {
        if (active) setRead({ key, declared });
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

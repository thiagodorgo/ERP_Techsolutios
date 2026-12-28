import { useEffect, useState } from "react";

import { isMockMode } from "../config/env";
import { readWholeCompanyAccess } from "../modules/fleet/guincheiros/guincheiros.service";
import type { GuincheirosApiContext } from "../modules/fleet/guincheiros/guincheiros.types";

const NO_CONTEXT: GuincheirosApiContext = {};

/**
 * `GET /me` diz se a pessoa vê a empresa inteira ou só os pátios liberados para ela. Serve para a tela avisar que os
 * números estão recortados. `null` = não se sabe (carregando, recusado ou fora do ar): a tela não afirma nada.
 */
export function useWholeCompanyAccess(enabled: boolean, context: GuincheirosApiContext = NO_CONTEXT): boolean | null {
  const [whole, setWhole] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    setWhole(null);
    if (!enabled || isMockMode()) return undefined;
    void readWholeCompanyAccess(context).then((next) => { if (active) setWhole(next); }).catch(() => undefined);
    return () => { active = false; };
  }, [context, enabled]);
  return whole;
}

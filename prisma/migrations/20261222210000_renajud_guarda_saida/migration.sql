-- B-FECHA-PATIO-RENAJUD (F1) — com Renajud ativo o veículo não sai do pátio, seja qual for a rota, a função ou o SQL.
-- Decisões do dono: "Bloquear, exceto leiloado"; "Judicial passa"; outro destino e reciclagem bloqueiam.
--
-- Duas tabelas dizem onde o veículo está: impound_processes (situação e pátio) e yard_spots (vaga). Um gatilho em cada
-- uma pergunta pelo veículo que está MUDANDO. Fecha por padrão: a lista é a das situações que NÃO são saída; situação
-- nova, que ninguém classificou, trava. A mesma tabela existe no código (SAIDA_POR_STATUS, impound-renajud.ts) e um teste
-- compara as duas. Voltar para IN_REMOVAL trava: dali a troca de pátio é livre, e seria uma saída em dois passos.
--
-- Só funções e gatilhos: nenhuma tabela, coluna ou linha muda. SECURITY INVOKER: as funções leem sob a política de
-- organização de quem escreve, e ainda filtram tenant_id. Carga por INSERT de processo não dispara o gatilho.
-- Limite declarado: mudar uma ÁREA inteira de pátio (yard_areas.yard_id) não passa por aqui; nenhum código faz isso.
BEGIN;

-- Sem o contexto da organização (ou com o de outra) a política esconde as linhas, e "não achei Renajud" pareceria "não tem
-- Renajud". Por isso a função primeiro exige ENXERGAR o processo: se não enxerga, dá erro, nunca responde que está livre.
CREATE OR REPLACE FUNCTION public.renajud_ativo(p_tenant uuid, p_process uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $f$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.impound_processes WHERE tenant_id = p_tenant AND id = p_process) THEN
    RAISE EXCEPTION 'renajud_processo_invisivel' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN EXISTS (SELECT 1 FROM public.process_legal_restrictions
    WHERE tenant_id = p_tenant AND process_id = p_process
      AND type = 'RENAJUD' AND valid_from <= clock_timestamp()
      AND (valid_to IS NULL OR valid_to > clock_timestamp()));
END;
$f$;

-- "Leiloado" é fato registrado: arremate com autor, que não caiu por falta de pagamento.
CREATE OR REPLACE FUNCTION public.renajud_arremate_registrado(p_tenant uuid, p_process uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $f$
  SELECT EXISTS (SELECT 1 FROM public.auction_attempts a
    WHERE a.tenant_id = p_tenant AND a.process_id = p_process AND a.outcome = 'SOLD' AND a.recorded_by IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.auction_attempts d
        WHERE d.tenant_id = a.tenant_id AND d.process_id = a.process_id
          AND d.outcome = 'NO_PAYMENT' AND d.defaulted_sale_round = a.round_number));
$f$;

-- "Ordem judicial" também é fato registrado: o ato, gravado antes de a situação mudar. O nome da situação não basta.
CREATE OR REPLACE FUNCTION public.renajud_ordem_judicial_registrada(p_tenant uuid, p_process uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $f$
  SELECT EXISTS (SELECT 1 FROM public.process_exits
    WHERE tenant_id = p_tenant AND process_id = p_process AND kind = 'JUDICIAL');
$f$;

CREATE OR REPLACE FUNCTION public.renajud_bloqueia(p_tenant uuid, p_process uuid, p_de_status text, p_para_status text) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $f$
  SELECT public.renajud_ativo(p_tenant, p_process)
     AND NOT (p_de_status = 'AUCTION_CLOSED' AND public.renajud_arremate_registrado(p_tenant, p_process))
     AND NOT (p_para_status = 'RELEASED_BY_COURT' AND public.renajud_ordem_judicial_registrada(p_tenant, p_process));
$f$;

CREATE OR REPLACE FUNCTION public.renajud_exige_livre(
  p_tenant uuid, p_process uuid, p_de_status text, p_para_status text, p_de_patio uuid, p_para_patio uuid
) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $f$
BEGIN
  IF (p_para_status IS DISTINCT FROM p_de_status AND p_para_status NOT IN (
        'RECEPTION','ACTIVE_CUSTODY','RELEASE_IN_PROGRESS','JUDICIAL_HOLD','AUCTION_ELIGIBLE',
        'AUCTION_PREP','LOTTED','AUCTIONED','AUCTION_CLOSED'))
     OR (p_de_status <> 'IN_REMOVAL' AND p_de_patio IS NOT NULL AND p_para_patio IS DISTINCT FROM p_de_patio) THEN
    IF public.renajud_bloqueia(p_tenant, p_process, p_de_status, p_para_status) THEN
      RAISE EXCEPTION 'renajud_saida_bloqueada' USING ERRCODE = 'check_violation', CONSTRAINT = 'renajud_saida_bloqueada';
    END IF;
  END IF;
END;
$f$;

CREATE OR REPLACE FUNCTION public.renajud_guarda_processo() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $f$
BEGIN
  PERFORM public.renajud_exige_livre(NEW.tenant_id, NEW.id, OLD.status, NEW.status, OLD.yard_id, NEW.yard_id);
  RETURN NEW;
END;
$f$;
CREATE TRIGGER "renajud_guarda_processo" BEFORE UPDATE OF status, yard_id ON public."impound_processes"
  FOR EACH ROW EXECUTE FUNCTION public.renajud_guarda_processo();

CREATE OR REPLACE FUNCTION public.renajud_guarda_vaga() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $f$
DECLARE p RECORD; patio_da_vaga uuid;
BEGIN
  IF NEW.current_process_id IS NULL THEN RETURN NEW; END IF; -- esvaziar a vaga não leva o veículo a outro pátio
  SELECT status, yard_id INTO p FROM public.impound_processes
   WHERE tenant_id = NEW.tenant_id AND id = NEW.current_process_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NEW; END IF; -- quem recusa é a chave estrangeira
  SELECT yard_id INTO patio_da_vaga FROM public.yard_areas WHERE tenant_id = NEW.tenant_id AND id = NEW.area_id;
  PERFORM public.renajud_exige_livre(NEW.tenant_id, NEW.current_process_id, p.status, p.status, p.yard_id, patio_da_vaga);
  RETURN NEW;
END;
$f$;
CREATE TRIGGER "renajud_guarda_vaga" BEFORE INSERT OR UPDATE OF current_process_id, area_id ON public."yard_spots"
  FOR EACH ROW EXECUTE FUNCTION public.renajud_guarda_vaga();

COMMIT;

-- Volta atrás: primeiro a versão anterior do servidor, depois as sentenças abaixo, numa transação. Nenhum dado se perde.
-- ROTEIRO DE VOLTA
-- DROP TRIGGER "renajud_guarda_vaga" ON public."yard_spots";
-- DROP TRIGGER "renajud_guarda_processo" ON public."impound_processes";
-- DROP FUNCTION public.renajud_guarda_vaga();
-- DROP FUNCTION public.renajud_guarda_processo();
-- DROP FUNCTION public.renajud_exige_livre(uuid, uuid, text, text, uuid, uuid);
-- DROP FUNCTION public.renajud_bloqueia(uuid, uuid, text, text);
-- DROP FUNCTION public.renajud_ordem_judicial_registrada(uuid, uuid);
-- DROP FUNCTION public.renajud_arremate_registrado(uuid, uuid);
-- DROP FUNCTION public.renajud_ativo(uuid, uuid);

# Ensaio de migração

O ensaio técnico é provisório e não autoriza o corte. O ensaio de aceite exige snapshot e manifesto congelados, versões fixas, decisões respondidas, mídia classificada, responsáveis disponíveis e as duas provas de volta atrás. Ambos partem de ambiente vazio e terminam com T5/T7, restore, smoke sem efeitos externos e reconciliação.

Cada execução deve ter uma referência opaca estável e distinta, registrada apenas na evidência privada; repetir o mesmo recibo não comprova dois ensaios. Compare os dois ensaios pelo snapshot, versões, contagens, totais e rejeições. Divergência bloqueia a repetição; outro snapshot exige nova série. Guarde evidências integrais em local privado e publique apenas agregados sanitizados.

Meça cada ensaio com `bash scripts/legacy-import/rehearsal.sh --dry-run <solicitacao.json> <recibo.json>` e compare os dois com `rehearsal.sh --compare <ensaio-1.json> <ensaio-2.json>`. As sete fases, os executores e os códigos de saída estão em [README.md](../../scripts/legacy-import/README.md). Os executores das fases estão em `rehearsal-step.ts`; as duas voltas rodam em cópias descartáveis, pelos mesmos serviços da volta real. Sem executor ligado para uma fase, o ensaio para e nenhum recibo nasce. Na etapa `opening`, a simulação de `cutover.sh --dry-run` só passa com a trava dos escritores e o parecer financeiro recebidos pelas portas.

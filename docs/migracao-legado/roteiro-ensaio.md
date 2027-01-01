# Ensaio de migração

O ensaio técnico é provisório e não autoriza o corte. O ensaio de aceite exige snapshot e manifesto congelados, versões fixas, decisões respondidas, mídia classificada, responsáveis disponíveis e as duas provas de volta atrás. Ambos partem de ambiente vazio e terminam com T5/T7, restore, smoke sem efeitos externos e reconciliação.

Cada execução deve ter uma referência opaca estável e distinta, registrada apenas na evidência privada; repetir o mesmo recibo não comprova dois ensaios. Compare os dois ensaios pelo snapshot, versões, contagens, totais e rejeições. Divergência bloqueia a repetição; outro snapshot exige nova série. Guarde evidências integrais em local privado e publique apenas agregados sanitizados.

Meça cada ensaio com `bash scripts/legacy-import/rehearsal.sh --dry-run <solicitacao.json> <recibo.json>` e compare os dois com `rehearsal.sh --compare <ensaio-1.json> <ensaio-2.json>`. As sete fases, os executores e os códigos de saída estão em [README.md](../../scripts/legacy-import/README.md). Os executores das fases estão em `rehearsal-step.ts`; as duas voltas rodam em cópias descartáveis, pelos mesmos serviços da volta real. Sem executor ligado para uma fase, o ensaio para e nenhum recibo nasce. Na etapa `opening`, a simulação de `cutover.sh --dry-run` só passa com a trava dos escritores e o parecer financeiro recebidos pelas portas.

## Sequência operacional dos dois ensaios

Execute esta sequência somente na janela autorizada, em ambiente descartável.
O comando `rehearsal.sh --dry-run` expõe o contrato das fases; seus executores
precisam ser ligados pelo chamador. Para executar os comandos de fase concretos
e guardar as medições privadas, use `cutover.sh --record-evidence`:

1. Fixe escopo, snapshot, manifesto, código e transformadores. Confira os recibos
   M01–M13, mídia, decisões, responsáveis, rotação da chave e os 89 fluxos. Prepare
   o primeiro ambiente vazio e as duas cópias de volta, conforme o README.
2. Monte o pedido técnico (`scope`, `execution_ref`, `phases`, `probe`), usando
   `rehearsal-step.ts` para as sete fases e a sonda. Grave com
   `cutover.sh --record-evidence technical_rehearsal <pedido-tecnico> <recibo-tecnico-novo>`.
3. Guarde os agregados da carga e da reconciliação, os aceites T5/T7, os recibos
   de restore e das duas voltas e a duração integral. O cronômetro de fases não
   substitui esses resultados de negócio.
4. Prepare novamente um ambiente vazio com o mesmo escopo e versões aprovados.
   Use outra `execution_ref` e inicie depois do término do primeiro ensaio. Grave
   com `cutover.sh --record-evidence acceptance_rehearsal <pedido-aceite>
   <recibo-aceite-novo> <recibo-tecnico>`. O técnico não é promovido a aceite.
5. Compare os resumos agregados por `rehearsal.sh --compare <resumo-tecnico>
   <resumo-aceite>`: cada resumo contém `snapshot_sha256`, `contract_version`,
   `transformer_version`, `counts`, `totals` e `rejections`. Não passe somente
   os recibos do cronômetro: eles não contêm todos esses agregados. Divergência
   conserva o corte bloqueado.
6. Registre a janela e os aceites privados. Siga [Do candidato ao pacote final](roteiro-corte.md#do-candidato-ao-pacote-final)
   para selar o conjunto e medir o dry-run final, preservando todos os arquivos.

Os JSONs de `ensaios/` são exemplos sintéticos. Não comprovam nenhuma destas
execuções e não devem ser copiados como medições do evento.

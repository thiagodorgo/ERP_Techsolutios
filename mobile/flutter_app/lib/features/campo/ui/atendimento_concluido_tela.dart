import 'package:flutter/material.dart';

import '../../../shared/ui/campo_kit.dart';

/// Quem concluiu: guincho (com veículo) ou prestador (com equipamento).
enum TipoAtendimento { guincho, prestador }

/// Comissão mostrada na conclusão.
enum ComissaoSituacao {
  /// Valor confirmado pela central.
  confirmada,

  /// Estimativa (em cálculo, ou a conclusão ainda não chegou à central).
  estimada,

  /// O perfil não tem comissão: o cartão some.
  semComissao,
}

/// B-LEG-M10-07 — Atendimento concluído (conclusao-guincho.png e
/// conclusao-prestador.png aprovados, maquete 2affb3ba): cabeçalho com o
/// selo do tipo, a comissão em destaque, distância e tempo, o resumo e o
/// botão "OK".
///
/// Pendências de backend (no diário do bloco): comissão por OS logo após
/// concluir (hoje o cálculo é por período) e distância/tempo porta a porta
/// já somados.
class AtendimentoConcluidoTela extends StatelessWidget {
  const AtendimentoConcluidoTela({
    required this.tipo,
    required this.codigoOs,
    this.finalizadoEm,
    required this.servico,
    required this.cliente,
    this.veiculo,
    this.equipamento,
    this.comissao = ComissaoSituacao.semComissao,
    this.valorComissao,
    this.detalheComissao,
    this.distanciaKm,
    this.tempo,
    this.situacao = CampoSituacao.normal,
    this.onOk,
    this.onVerTrechos,
    this.onVerTempo,
    this.onVerFila,
    this.onTentarDeNovo,
    this.avisos = const [],
    this.pecas,
    this.fotos,
    this.filaNoRodape = true,
    this.minutosAtualizado = 2,
    super.key,
  });

  /// Faixas e cartões do aparelho (erro, comissão sem valor), no topo.
  final List<Widget> avisos;

  /// Quantidade de peças usadas; nulo esconde a linha.
  final String? pecas;

  /// Fotos desta OS guardadas no aparelho; nulo: não sabemos quantas.
  final int? fotos;

  /// Falso: o "OK" continua no rodapé mesmo com o envio na fila.
  final bool filaNoRodape;

  /// Nulo: o aparelho não sabe quando atualizou, e a linha some.
  final int? minutosAtualizado;

  final TipoAtendimento tipo;
  final String codigoOs;
  final String? finalizadoEm;
  final String servico;
  final String cliente;
  final CampoVeiculo? veiculo;
  final String? equipamento;
  final ComissaoSituacao comissao;
  final String? valorComissao;
  final String? detalheComissao;
  final String? distanciaKm;
  final String? tempo;
  final CampoSituacao situacao;
  final VoidCallback? onOk;
  final VoidCallback? onVerTrechos;
  final VoidCallback? onVerTempo;
  final VoidCallback? onVerFila;
  final VoidCallback? onTentarDeNovo;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final enviando =
        situacao == CampoSituacao.fila || situacao == CampoSituacao.offline;
    final falha = situacao == CampoSituacao.falha;
    final prestador = tipo == TipoAtendimento.prestador;
    final estimada = comissao == ComissaoSituacao.estimada || enviando || falha;
    // "a conclusão, 3 fotos e a assinatura": com o número do aparelho.
    final guardado = switch (fotos) {
      null => 'a conclusão, as fotos e a assinatura',
      0 => 'a conclusão e a assinatura',
      1 => 'a conclusão, 1 foto e a assinatura',
      final n => 'a conclusão, $n fotos e a assinatura',
    };

    Widget metrica(
      IconData icone,
      String rotulo,
      String valor,
      String sub,
      String semantica,
      VoidCallback? onTap,
    ) => Expanded(
      child: Semantics(
        button: onTap != null,
        label: semantica,
        excludeSemantics: true,
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(12),
          child: CampoCartao(
            // Sozinho, o cartão alinha com os demais.
            margin: EdgeInsets.symmetric(
              horizontal: distanciaKm != null && tempo != null ? 4 : 0,
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Icon(icone, size: 16),
                    const SizedBox(width: 6),
                    Expanded(child: Text(rotulo, style: t.labelMedium)),
                    if (onTap != null)
                      const Icon(Icons.chevron_right, size: 16),
                  ],
                ),
                Text(
                  valor,
                  style: t.headlineSmall?.copyWith(fontWeight: FontWeight.w800),
                ),
                Text(sub, style: t.bodySmall),
              ],
            ),
          ),
        ),
      ),
    );

    return CampoTela(
      situacao: situacao,
      cabecalho: AtendimentoConcluidoCabecalho(
        tipo: tipo,
        codigoOs: codigoOs,
        situacao: situacao,
        finalizadoEm: finalizadoEm,
      ),
      rotuloCarregando: 'Carregando o resumo',
      onTentarDeNovo: onTentarDeNovo,
      onVerFila: onVerFila,
      filaNoRodape: filaNoRodape,
      corpo: [
        ...avisos,
        if (minutosAtualizado != null ||
            (situacao != CampoSituacao.normal &&
                situacao != CampoSituacao.fila &&
                situacao != CampoSituacao.falha))
          CampoTopoSituacao(
            minutos: minutosAtualizado ?? 0,
            situacao: situacao,
            textoSemRede: prestador
                ? 'Sem conexão. A conclusão e as fotos ficam guardadas no aparelho e vão quando a internet voltar. A assinatura ainda não é guardada nem enviada à central.'
                : 'Sem conexão. A${guardado.substring(1)} ficam guardadas no aparelho e vão quando a internet voltar.',
            textoDesatualizado:
                'O valor da comissão pode ter mudado na central.',
          ),
        if (falha)
          CampoCartaoSituacao(
            tom: CampoTom.erro,
            icone: Icons.error_outline,
            titulo: 'A central não aceitou a conclusão',
            texto: prestador
                ? 'A conclusão e as fotos seguem na fila, no aparelho. A assinatura ainda não é guardada nem enviada à central.'
                : 'Nada foi perdido: $guardado seguem na fila, no aparelho.',
          ),
        if (comissao != ComissaoSituacao.semComissao)
          CampoCartao(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Icon(
                      estimada ? Icons.schedule : Icons.payments_outlined,
                      size: 16,
                    ),
                    const SizedBox(width: 6),
                    Text('Sua comissão', style: t.labelLarge),
                  ],
                ),
                Text(
                  estimada
                      ? '≈ ${valorComissao ?? '—'}'
                      : (valorComissao ?? '—'),
                  style: t.headlineMedium?.copyWith(
                    fontWeight: FontWeight.w800,
                  ),
                ),
                Text(
                  estimada
                      ? (comissao == ComissaoSituacao.estimada && !enviando
                            ? 'Em cálculo na central · o valor final aparece aqui'
                            : 'Estimativa · a central confirma depois de receber a conclusão')
                      : (detalheComissao ?? ''),
                  style: t.bodySmall,
                ),
              ],
            ),
          ),
        if (distanciaKm != null || tempo != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: Row(
              children: [
                if (distanciaKm != null)
                  metrica(
                    Icons.navigation_outlined,
                    'Distância',
                    distanciaKm!,
                    'km · ver trechos',
                    'Distância $distanciaKm km, ver trechos',
                    onVerTrechos,
                  ),
                if (tempo != null)
                  metrica(
                    Icons.schedule,
                    'Tempo',
                    tempo!,
                    onVerTempo == null
                        ? 'do atendimento'
                        : 'porta a porta · detalhes',
                    onVerTempo == null
                        ? 'Tempo $tempo do atendimento'
                        : 'Tempo $tempo porta a porta, ver detalhes',
                    onVerTempo,
                  ),
              ],
            ),
          ),
        CampoCartao(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text('Resumo do atendimento', style: t.labelLarge),
                  ),
                  Text(
                    codigoOs,
                    style: t.labelLarge?.copyWith(fontFamily: 'monospace'),
                  ),
                ],
              ),
              CampoInfoLinha(
                icone: Icons.build_outlined,
                rotulo: 'Serviço',
                valor: servico,
              ),
              CampoInfoLinha(
                icone: Icons.apartment_outlined,
                rotulo: 'Cliente',
                valor: cliente,
              ),
              if (tipo == TipoAtendimento.guincho && veiculo != null)
                CampoGradeVeiculo(veiculo!)
              else if (equipamento != null)
                CampoInfoLinha(
                  icone: Icons.inventory_2_outlined,
                  rotulo: 'Equipamento',
                  valor: equipamento!,
                ),
              if (pecas != null)
                CampoInfoLinha(
                  icone: Icons.inventory_2_outlined,
                  rotulo: 'Peças usadas',
                  valor: pecas!,
                ),
              if (finalizadoEm case final horario?)
                CampoInfoLinha(
                  icone: Icons.schedule,
                  rotulo: 'Finalizado em',
                  valor: horario,
                ),
            ],
          ),
        ),
      ],
      rodape: CampoRodape(
        nota: enviando
            ? 'Pode seguir para a próxima OS: o envio acontece sozinho quando a internet voltar.'
            : null,
        botao: CampoBotaoPrincipal(rotulo: 'OK', onPressed: onOk ?? () {}),
      ),
    );
  }
}

/// Cabeçalho aprovado, compartilhado pelo recibo e pelo envio da pré-entrada.
class AtendimentoConcluidoCabecalho extends StatelessWidget {
  const AtendimentoConcluidoCabecalho({
    required this.tipo,
    required this.codigoOs,
    required this.situacao,
    this.finalizadoEm,
    super.key,
  });

  final TipoAtendimento tipo;
  final String codigoOs;
  final CampoSituacao situacao;
  final String? finalizadoEm;

  @override
  Widget build(BuildContext context) {
    final enviando =
        situacao == CampoSituacao.fila || situacao == CampoSituacao.offline;
    final falha = situacao == CampoSituacao.falha;
    final tomIcone = enviando
        ? CampoTom.pendente
        : (falha ? CampoTom.erro : CampoTom.sucesso);
    final cores = campoTom(context, tomIcone);
    final titulo = enviando
        ? 'Concluído no aparelho'
        : (falha ? 'Conclusão não aceita' : 'Atendimento concluído');
    return CampoCabecalho(
      titulo: titulo,
      subtitulo: finalizadoEm == null
          ? codigoOs
          : '$codigoOs · finalizado $finalizadoEm',
      selo: CampoSelo(
        tipo == TipoAtendimento.guincho ? 'Guincho' : 'Prestador',
        CampoTom.informacao,
      ),
      iconeInicio: Container(
        width: 40,
        height: 40,
        decoration: BoxDecoration(color: cores.fundo, shape: BoxShape.circle),
        child: Icon(
          enviando
              ? Icons.pending_actions_outlined
              : (falha ? Icons.error_outline : Icons.check),
          color: cores.frente,
        ),
      ),
    );
  }
}

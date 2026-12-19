import 'package:flutter/material.dart';

import '../domain/campo_os.dart';
import 'campo_kit.dart';
import 'campo_os_widgets.dart';

/// Etapa da OS no detalhe (selo do cabeçalho, cartão de situação e botão).
enum DetalheOsEtapa {
  iniciar,
  rota,
  noLocal,
  concluida,
  conflito,
  cancelada,

  /// A central passou a OS para outra pessoa.
  naoEstaComVoce,
}

/// B-LEG-M10-07 — Detalhe da OS (os-detalhe.png aprovado, maquete
/// 1ee8ad9f): situação no cabeçalho, código e prioridade, serviço, cliente,
/// Veículo, Local e agendamento (sem mapa: "Abrir no GPS"), SLA e Contato;
/// rodapé só com o botão do fluxo, na largura toda.
class DetalheOsTela extends StatelessWidget {
  const DetalheOsTela({
    required this.os,
    required this.etapa,
    this.situacao = CampoSituacao.normal,
    this.textoSituacao,
    this.minutosAtualizado = 2,
    this.onAcaoPrincipal,
    this.onAbrirGps,
    this.onLigar,
    this.onVerFila,
    this.onVoltarParaOs,
    this.onAtualizar,
    this.onTentarDeNovo,
    super.key,
  });

  final CampoOs os;
  final DetalheOsEtapa etapa;
  final CampoSituacao situacao;

  /// Título e explicação do cartão de situação (ex.: "A caminho desde
  /// 10:12" / "Previsão de chegada 10:16."). Nulo esconde o cartão.
  final (String, String)? textoSituacao;
  final int minutosAtualizado;
  final VoidCallback? onAcaoPrincipal;
  final VoidCallback? onAbrirGps;
  final VoidCallback? onLigar;
  final VoidCallback? onVerFila;
  final VoidCallback? onVoltarParaOs;
  final VoidCallback? onAtualizar;
  final VoidCallback? onTentarDeNovo;

  static CampoSelo seloDaEtapa(DetalheOsEtapa e) => switch (e) {
    DetalheOsEtapa.iniciar => const CampoSelo('A iniciar', CampoTom.neutro),
    DetalheOsEtapa.rota => const CampoSelo('Em rota', CampoTom.atencao),
    DetalheOsEtapa.noLocal => const CampoSelo('No local', CampoTom.informacao),
    DetalheOsEtapa.concluida => const CampoSelo('Concluída', CampoTom.sucesso),
    DetalheOsEtapa.conflito => const CampoSelo('Mudou', CampoTom.erro),
    DetalheOsEtapa.cancelada => const CampoSelo('Cancelada', CampoTom.erro),
    DetalheOsEtapa.naoEstaComVoce => const CampoSelo('Reatribuída', CampoTom.erro),
  };

  static (IconData, String) botaoDaEtapa(DetalheOsEtapa e) => switch (e) {
    DetalheOsEtapa.iniciar => (Icons.navigation_outlined, 'Iniciar atendimento'),
    DetalheOsEtapa.rota => (Icons.flag_outlined, 'Cheguei no local'),
    DetalheOsEtapa.noLocal => (Icons.checklist, 'Checklist de coleta'),
    DetalheOsEtapa.concluida => (Icons.assignment_outlined, 'Ver o resumo'),
    _ => (Icons.arrow_back, 'Voltar para as OS'),
  };

  (CampoTom, IconData)? _tomDaSituacao() => switch (etapa) {
    DetalheOsEtapa.rota => (CampoTom.pendente, Icons.navigation_outlined),
    DetalheOsEtapa.noLocal => (CampoTom.informacao, Icons.flag_outlined),
    DetalheOsEtapa.concluida => (CampoTom.sucesso, Icons.check_circle_outline),
    DetalheOsEtapa.conflito => (CampoTom.erro, Icons.warning_amber_outlined),
    DetalheOsEtapa.cancelada => (CampoTom.erro, Icons.cancel_outlined),
    _ => null,
  };

  @override
  Widget build(BuildContext context) {
    final emRota =
        etapa == DetalheOsEtapa.iniciar || etapa == DetalheOsEtapa.rota;
    final selo = seloEnvio(situacao) ?? seloDaEtapa(etapa);
    final cabecalho = CampoCabecalho(
      titulo: 'Detalhe da OS',
      subtitulo: 'Somente leitura',
      selo: situacao.bloqueiaConteudo ||
              etapa == DetalheOsEtapa.naoEstaComVoce
          ? null
          : selo,
      rotuloVoltar: 'Voltar para as OS',
      onVoltar: onVoltarParaOs,
    );

    if (etapa == DetalheOsEtapa.naoEstaComVoce && !situacao.bloqueiaConteudo) {
      return CampoTela(
        situacao: CampoSituacao.normal,
        cabecalho: cabecalho,
        corpo: const [
          CampoVazio(
            icone: Icons.info_outline,
            titulo: 'Esta OS não está mais com você',
            descricao:
                'A central passou a OS para outra pessoa. O que você fez nela e ainda não enviou fica na fila para revisão.',
          ),
        ],
        rodape: CampoRodape(
          botao: CampoBotaoPrincipal(
            rotulo: 'Voltar para as OS',
            onPressed: onVoltarParaOs ?? () => Navigator.of(context).maybePop(),
          ),
        ),
      );
    }

    final tomSit = _tomDaSituacao();
    final corpo = <Widget>[
      CampoTopoOs(os: os),
      const SizedBox(height: 12),
      CampoTopoSituacao(
        situacao: situacao,
        minutos: minutosAtualizado,
        onAtualizar: onAtualizar,
        textoSemRede:
            'Sem conexão. Você pode seguir: cada etapa fica guardada no aparelho e vai quando a internet voltar.',
      ),
      if (situacao == CampoSituacao.fila)
        CampoCartaoSituacao(
          tom: CampoTom.pendente,
          icone: Icons.pending_actions_outlined,
          titulo: textoSituacao?.$1 ?? 'Etapa guardada no aparelho',
          texto:
              textoSituacao?.$2 ??
              'Vai para a central quando a conexão voltar.',
        )
      else if (situacao == CampoSituacao.falha)
        CampoCartaoSituacao(
          tom: CampoTom.erro,
          icone: Icons.error_outline,
          titulo: textoSituacao?.$1 ?? 'A etapa não foi aceita',
          texto:
              textoSituacao?.$2 ??
              'Nada foi perdido: a ação está na fila de envio.',
        )
      else if (tomSit != null && textoSituacao != null)
        CampoCartaoSituacao(
          tom: tomSit.$1,
          icone: tomSit.$2,
          titulo: textoSituacao!.$1,
          texto: textoSituacao!.$2,
        ),
      const CampoSecao('Veículo'),
      CampoCartao(child: CampoGradeVeiculo(os.veiculo)),
      const CampoSecao('Local e agendamento'),
      CampoCartao(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            CampoInfoLinha(
              icone: Icons.place_outlined,
              tom: CampoTom.informacao,
              rotulo: 'Endereço',
              valor: os.endereco,
            ),
            CampoInfoLinha(
              icone: Icons.schedule,
              tom: CampoTom.atencao,
              rotulo: 'Janela de atendimento',
              valor: os.janela,
            ),
            CampoInfoLinha(
              icone: Icons.navigation_outlined,
              tom: CampoTom.sucesso,
              rotulo: 'Distância',
              valor: os.distancia ?? 'Veja no GPS do aparelho',
              trailing: BotaoAbrirGps(onPressed: onAbrirGps),
            ),
            if (emRota || situacao == CampoSituacao.offline)
              Text(
                'O GPS do aparelho abre com o endereço. Ao chegar, volte ao app e toque em Cheguei no local.',
                style: Theme.of(context).textTheme.bodySmall,
              ),
          ],
        ),
      ),
      if (os.sla != null &&
          etapa != DetalheOsEtapa.concluida &&
          etapa != DetalheOsEtapa.cancelada)
        CampoFaixa(
          tom: CampoTom.atencao,
          icone: Icons.timer_outlined,
          destaque: 'SLA',
          texto: os.sla!,
        ),
      if (os.contatoNome != null) ...[
        const CampoSecao('Contato'),
        CampoCartao(
          child: Row(
            children: [
              CircleAvatar(
                radius: 22,
                child: Text(_iniciais(os.contatoNome!)),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      os.contatoNome!,
                      style: const TextStyle(fontWeight: FontWeight.w700),
                    ),
                    Text(
                      [os.contatoPapel, os.contatoTelefone]
                          .whereType<String>()
                          .join(' · '),
                    ),
                  ],
                ),
              ),
              if (os.contatoTelefone != null)
                IconButton(
                  tooltip:
                      'Ligar para ${os.contatoNome}, ${os.contatoTelefone}',
                  constraints: const BoxConstraints(
                    minWidth: campoAlvoMinimo,
                    minHeight: campoAlvoMinimo,
                  ),
                  onPressed: onLigar ?? () {},
                  icon: const Icon(Icons.phone_outlined),
                ),
            ],
          ),
        ),
      ],
    ];

    final Widget rodape;
    if (etapa == DetalheOsEtapa.cancelada) {
      rodape = CampoRodape(
        botao: CampoBotaoPrincipal(
          rotulo: 'Voltar para as OS',
          onPressed: onVoltarParaOs ?? () => Navigator.of(context).maybePop(),
        ),
      );
    } else if (etapa == DetalheOsEtapa.conflito) {
      rodape = CampoRodapeFila(onVerFila: onVerFila);
    } else {
      final b = botaoDaEtapa(etapa);
      rodape = CampoRodape(
        nota: situacao == CampoSituacao.offline
            ? 'Sem conexão: a etapa fica guardada e vai quando a internet voltar.'
            : null,
        botao: CampoBotaoPrincipal(
          rotulo: b.$2,
          icone: b.$1,
          onPressed: onAcaoPrincipal ?? () {},
        ),
      );
    }

    return CampoTela(
      situacao: situacao,
      cabecalho: cabecalho,
      corpo: corpo,
      rodape: rodape,
      tituloErro: 'Não foi possível carregar a OS',
      textoSemAcesso:
          'Esta OS não está com você ou seu perfil não pode abri-la. Fale com a central.',
      onTentarDeNovo: onTentarDeNovo,
      onVoltarSemAcesso: onVoltarParaOs,
      onVerFila: onVerFila,
    );
  }

  static String _iniciais(String nome) {
    final partes = nome.trim().split(RegExp(r'\s+'));
    if (partes.isEmpty || partes.first.isEmpty) return '?';
    final a = partes.first[0];
    final b = partes.length > 1 ? partes.last[0] : '';
    return (a + b).toUpperCase();
  }
}

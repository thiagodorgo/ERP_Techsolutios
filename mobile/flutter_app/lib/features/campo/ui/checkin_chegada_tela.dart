import 'package:flutter/material.dart';

import '../domain/campo_os.dart';
import '../../../shared/ui/campo_kit.dart';
import 'campo_os_widgets.dart';

/// Etapa do check-in de chegada.
enum CheckinEtapa {
  /// Antes de sair: "Iniciar atendimento".
  iniciar,

  /// A caminho: "Cheguei no local".
  rota,

  /// O aparelho está no endereço: "Confirmar chegada".
  noEndereco,

  /// O aparelho está longe do endereço: "Ainda não" / "Confirmar assim".
  longe,

  /// A localização do aparelho está desligada: "Ativar a localização".
  semLocalizacao,

  /// A chegada foi confirmada: "Começar a coleta" (ou "o atendimento"), que é
  /// outra ação, diferente de confirmar a chegada.
  noLocal,
}

/// B-LEG-M10-07 — Check-in de chegada (checkin-chegada.png aprovado,
/// maquete 2affb3ba). Distância com "Abrir no GPS" no lugar do mapa (app
/// v1 sem mapa), o cartão da OS e o botão fixo, que é sempre a próxima coisa
/// a fazer. Nada aparece como feito antes de a central confirmar.
class CheckinChegadaTela extends StatelessWidget {
  const CheckinChegadaTela({
    required this.os,
    required this.etapa,
    this.situacao = CampoSituacao.normal,
    this.distancia,
    this.horaSaida,
    this.previsaoChegada,
    this.onIniciar,
    this.onCheguei,
    this.onConfirmarChegada,
    this.onAindaNao,
    this.onAtivarLocalizacao,
    this.onAbrirGps,
    this.onVerFila,
    this.onVoltar,
    this.onTentarDeNovo,
    this.onAtualizar,
    this.onComecar,
    this.onNaoFoiPossivel,
    this.guincho = true,
    this.passo,
    this.minutosAtualizado = 2,
    this.naFila = 1,
    this.botaoGps,
    this.avisos = const [],
    this.envioPendente,
    this.localizacaoDesligada = false,
    this.horaChegada,
    this.seloTexto,
    this.ocupado = false,
    super.key,
  });

  final CampoOs os;
  final CheckinEtapa etapa;
  final CampoSituacao situacao;

  /// "600 m · 2 min" ou "Você está a 40 m". Nulo: o backend não calcula.
  final String? distancia;
  final String? horaSaida;
  final String? previsaoChegada;
  final VoidCallback? onIniciar;
  final VoidCallback? onCheguei;
  final VoidCallback? onConfirmarChegada;
  final VoidCallback? onAindaNao;
  final VoidCallback? onAtivarLocalizacao;
  final VoidCallback? onAbrirGps;
  final VoidCallback? onVerFila;
  final VoidCallback? onVoltar;
  final VoidCallback? onTentarDeNovo;
  final VoidCallback? onAtualizar;

  /// Na etapa [CheckinEtapa.noLocal]: começa a coleta ou o atendimento.
  final VoidCallback? onComecar;

  /// "Não foi possível iniciar", em "Mais ações"; nulo esconde.
  final VoidCallback? onNaoFoiPossivel;

  /// Guincho (6 passos) ou prestador (4).
  final bool guincho;

  /// Passo ativo; nulo deriva da etapa.
  final int? passo;

  /// Nulo: o aparelho não sabe quando atualizou, e a linha some.
  final int? minutosAtualizado;
  final int naFila;
  final Widget? botaoGps;

  /// Faixas e cartões que pedem atenção (conflito, recusa), no topo.
  final List<Widget> avisos;

  /// Texto do que está guardado no aparelho aguardando envio; nulo esconde.
  /// O botão do fluxo continua disponível (nada trava sem internet).
  final String? envioPendente;

  /// O aparelho está com a localização desligada ou sem permissão.
  final bool localizacaoDesligada;
  final String? horaChegada;
  final String? seloTexto;
  final bool ocupado;

  CampoSelo get _selo => switch (etapa) {
    CheckinEtapa.iniciar => const CampoSelo('A iniciar', CampoTom.neutro),
    CheckinEtapa.noEndereco ||
    CheckinEtapa.noLocal => const CampoSelo('No local', CampoTom.informacao),
    _ => const CampoSelo('A caminho', CampoTom.atencao),
  };

  String get _rotuloComecar =>
      guincho ? 'Começar a coleta' : 'Começar o atendimento';

  Widget? _cartaoEtapa() {
    if (situacao.noAparelho) return null;
    return switch (etapa) {
      CheckinEtapa.rota => CampoCartaoSituacao(
        tom: CampoTom.pendente,
        icone: Icons.navigation_outlined,
        titulo: 'A caminho${horaSaida == null ? '' : ' desde $horaSaida'}',
        texto: previsaoChegada == null
            ? null
            : 'Previsão de chegada $previsaoChegada.',
      ),
      CheckinEtapa.noEndereco => CampoCartaoSituacao(
        tom: CampoTom.sucesso,
        icone: Icons.gps_fixed,
        titulo: 'Você está no endereço',
        texto:
            '${distancia ?? 'Perto'} de ${os.endereco}. Confirme a chegada para abrir o checklist de coleta.',
      ),
      CheckinEtapa.longe => CampoCartaoSituacao(
        tom: CampoTom.atencao,
        icone: Icons.warning_amber_outlined,
        titulo: 'Você ainda está ${distancia ?? 'longe'} do endereço',
        texto:
            'Se já chegou (por exemplo, numa entrada de fundos), confirme assim mesmo: a central vê a distância registrada.',
      ),
      CheckinEtapa.semLocalizacao => const CampoCartaoSituacao(
        tom: CampoTom.erro,
        icone: Icons.gps_off,
        titulo: 'A localização do aparelho está desligada',
        texto:
            'Sem ela não dá para confirmar a chegada. Ative nas configurações do aparelho.',
      ),
      CheckinEtapa.iniciar => null,
      CheckinEtapa.noLocal => CampoCartaoSituacao(
        tom: CampoTom.sucesso,
        icone: Icons.check_circle_outline,
        titulo: horaChegada == null
            ? 'Chegada registrada'
            : 'Chegada registrada às $horaChegada',
      ),
    };
  }

  VoidCallback? _toque(VoidCallback? acao) => ocupado ? null : (acao ?? () {});

  Widget _rodape(BuildContext context) {
    final offline = situacao == CampoSituacao.offline;
    final nota = offline
        ? 'Sem conexão: a etapa fica guardada no aparelho e vai quando a internet voltar.'
        : null;
    switch (etapa) {
      case CheckinEtapa.iniciar:
        return CampoRodape(
          nota: nota,
          botao: CampoBotaoPrincipal(
            key: const Key('checkin-start-route'),
            rotulo: 'Iniciar atendimento',
            icone: Icons.navigation_outlined,
            onPressed: _toque(onIniciar),
          ),
        );
      case CheckinEtapa.rota:
        return CampoRodape(
          nota: nota,
          botao: CampoBotaoPrincipal(
            key: const Key('checkin-arrived'),
            rotulo: 'Cheguei no local',
            icone: Icons.flag_outlined,
            onPressed: _toque(onCheguei),
          ),
        );
      case CheckinEtapa.noEndereco:
        return CampoRodape(
          nota: nota,
          botao: CampoBotaoPrincipal(
            rotulo: 'Confirmar chegada',
            icone: Icons.check,
            onPressed: onConfirmarChegada ?? () {},
          ),
        );
      case CheckinEtapa.longe:
        return CampoRodape(
          nota: nota,
          botao: Row(
            children: [
              SizedBox(
                width: 120,
                child: CampoBotaoPrincipal(
                  rotulo: 'Ainda não',
                  secundario: true,
                  onPressed: onAindaNao ?? () {},
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: CampoBotaoPrincipal(
                  rotulo: 'Confirmar assim',
                  icone: Icons.check,
                  onPressed: onConfirmarChegada ?? () {},
                ),
              ),
            ],
          ),
        );
      case CheckinEtapa.noLocal:
        return CampoRodape(
          nota: nota,
          botao: CampoBotaoPrincipal(
            key: const Key('checkin-start-service'),
            rotulo: _rotuloComecar,
            icone: Icons.play_arrow_outlined,
            onPressed: _toque(onComecar),
          ),
        );
      case CheckinEtapa.semLocalizacao:
        return CampoRodape(
          nota: nota,
          botao: CampoBotaoPrincipal(
            rotulo: 'Ativar a localização',
            icone: Icons.gps_fixed,
            onPressed: onAtivarLocalizacao ?? () {},
          ),
        );
    }
  }

  void _maisAcoes(BuildContext context) {
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (folha) => CampoFolha(
        titulo: 'Mais ações',
        children: [
          CampoBotaoPrincipal(
            key: const Key('checkin-block'),
            rotulo: 'Não foi possível iniciar',
            icone: Icons.cancel_outlined,
            perigo: true,
            onPressed: () {
              Navigator.of(folha).pop();
              onNaoFoiPossivel!();
            },
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final selo =
        seloEnvio(situacao) ??
        (seloTexto == null ? _selo : CampoSelo(seloTexto!, _selo.tom));
    final noLocal = etapa == CheckinEtapa.noLocal;
    final semDistancia = distancia == null;
    final distTxt = situacao == CampoSituacao.offline && botaoGps == null
        ? 'Sem conexão'
        : etapa == CheckinEtapa.semLocalizacao
        ? 'Localização desligada'
        : (distancia ?? 'Veja no GPS do aparelho');
    final ajudaGps =
        etapa == CheckinEtapa.iniciar ||
        etapa == CheckinEtapa.rota ||
        situacao.noAparelho;
    final cartaoEtapa = _cartaoEtapa();
    final mostraTopo =
        situacao != CampoSituacao.normal || minutosAtualizado != null;
    final contato = os.contatoTelefone;
    return CampoTela(
      key: const Key('checkin-chegada'),
      situacao: situacao,
      naFila: naFila,
      cabecalho: CampoCabecalho(
        titulo: switch (etapa) {
          CheckinEtapa.iniciar => 'Início',
          CheckinEtapa.noLocal => guincho ? 'Coleta' : 'No local',
          _ => guincho ? 'Rota coleta' : 'Rota',
        },
        subtitulo: '${os.codigo} · ${os.servico.split(' · ').first}',
        selo: situacao.bloqueiaConteudo ? null : selo,
        rotuloVoltar: 'Voltar para as OS',
        onVoltar: onVoltar,
      ),
      passos: CampoPassos(
        nomes: guincho ? CampoPassos.guincho : CampoPassos.prestador,
        atual:
            passo ??
            switch (etapa) {
              CheckinEtapa.iniciar => 0,
              CheckinEtapa.noLocal => 2,
              _ => 1,
            },
      ),
      onTentarDeNovo: onTentarDeNovo,
      onVoltarSemAcesso: onVoltar,
      onVerFila: onVerFila,
      corpo: [
        ...avisos,
        if (mostraTopo)
          CampoTopoSituacao(
            key: situacao == CampoSituacao.offline
                ? const ValueKey('checkin-sem-conexao')
                : null,
            situacao: situacao,
            minutos: minutosAtualizado ?? 0,
            onAtualizar: onAtualizar,
            textoSemRede:
                'Sem conexão. Você pode seguir: o início e a chegada ficam guardados no aparelho e vão quando a internet voltar.',
          ),
        CampoCartaoEnvio(situacao: situacao, oQue: '"Iniciar atendimento"'),
        if (envioPendente != null)
          CampoFaixa(
            key: const ValueKey('checkin-pendente'),
            tom: CampoTom.pendente,
            icone: Icons.pending_actions_outlined,
            texto: envioPendente!,
            acao: onVerFila == null ? null : 'Ver fila',
            onAcao: onVerFila,
          ),
        if (!noLocal)
          CampoCartaoGps(
            rotulo: semDistancia
                ? 'Caminho até o endereço'
                : 'Distância até o endereço',
            distancia: distTxt,
            mostrarAjuda: ajudaGps,
            onAbrirGps: onAbrirGps,
            botao: botaoGps,
          ),
        if (localizacaoDesligada && etapa == CheckinEtapa.rota)
          const CampoCartaoSituacao(
            tom: CampoTom.erro,
            icone: Icons.gps_off,
            titulo: 'A localização do aparelho está desligada',
            texto:
                'Sem ela não dá para confirmar a chegada. Ative nas configurações do aparelho.',
          ),
        ?cartaoEtapa,
        CampoCartao(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              CampoTopoOs(os: os, selo: selo),
              if (!os.veiculo.vazio) ...[
                const Divider(height: 24),
                CampoGradeVeiculo(os.veiculo),
              ],
              const Divider(height: 24),
              CampoInfoLinha(icone: Icons.place_outlined, valor: os.endereco),
              if (os.janela.isNotEmpty)
                CampoInfoLinha(icone: Icons.schedule, valor: os.janela),
              if (contato != null)
                CampoInfoLinha(
                  icone: Icons.person_outline,
                  rotulo: 'Contato',
                  valor: contato,
                ),
            ],
          ),
        ),
        if (onNaoFoiPossivel != null)
          Center(
            child: TextButton.icon(
              key: const Key('checkin-mais-acoes'),
              style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
              onPressed: () => _maisAcoes(context),
              icon: const Icon(Icons.more_horiz),
              label: const Text('Mais ações'),
            ),
          ),
      ],
      rodape: _rodape(context),
    );
  }
}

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
    if (etapa == CheckinEtapa.rota &&
        horaSaida == null &&
        previsaoChegada == null) {
      return null;
    }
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
        titulo: 'Perto do endereço',
        texto: distancia,
      ),
      CheckinEtapa.longe => CampoCartaoSituacao(
        tom: CampoTom.atencao,
        icone: Icons.warning_amber_outlined,
        titulo: 'Você está ${distancia ?? 'longe do endereço'}',
        texto: 'Se já chegou, confirme: a central vê a distância.',
      ),
      CheckinEtapa.semLocalizacao => null,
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
    switch (etapa) {
      case CheckinEtapa.iniciar:
        return CampoRodape(
          botao: CampoBotaoPrincipal(
            key: const Key('checkin-start-route'),
            rotulo: 'Iniciar atendimento',
            icone: Icons.navigation_outlined,
            onPressed: _toque(onIniciar),
          ),
        );
      case CheckinEtapa.rota:
        return CampoRodape(
          botao: CampoBotaoPrincipal(
            key: const Key('checkin-arrived'),
            rotulo: 'Cheguei no local',
            icone: Icons.flag_outlined,
            onPressed: _toque(onCheguei),
          ),
        );
      case CheckinEtapa.noEndereco:
        return CampoRodape(
          botao: CampoBotaoPrincipal(
            rotulo: 'Confirmar chegada',
            icone: Icons.check,
            onPressed: onConfirmarChegada ?? () {},
          ),
        );
      case CheckinEtapa.longe:
        return CampoRodape(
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
          botao: CampoBotaoPrincipal(
            key: const Key('checkin-start-service'),
            rotulo: _rotuloComecar,
            icone: Icons.play_arrow_outlined,
            onPressed: _toque(onComecar),
          ),
        );
      case CheckinEtapa.semLocalizacao:
        return CampoRodape(
          botao: CampoBotaoPrincipal(
            rotulo: 'Ativar localização',
            icone: Icons.gps_fixed,
            onPressed: onAtivarLocalizacao ?? () {},
          ),
        );
    }
  }

  @override
  Widget build(BuildContext context) {
    final selo =
        seloEnvio(situacao) ??
        (seloTexto == null ? _selo : CampoSelo(seloTexto!, _selo.tom));
    final noLocal = etapa == CheckinEtapa.noLocal;
    final cartaoEtapa = _cartaoEtapa();
    final mostraTopo =
        situacao != CampoSituacao.normal || minutosAtualizado != null;
    final contato = os.contatoTelefone;
    return CampoTela(
      key: const Key('checkin-chegada'),
      situacao: situacao == CampoSituacao.offline
          ? CampoSituacao.normal
          : situacao,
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
          if (situacao == CampoSituacao.offline)
            CampoFaixa(
              key: const ValueKey('checkin-sem-conexao'),
              tom: CampoTom.atencao,
              icone: Icons.cloud_off_outlined,
              texto: 'Sem conexão · fica guardado no aparelho',
              acao: onVerFila == null ? null : 'Ver fila',
              onAcao: onVerFila,
            )
          else
            CampoTopoSituacao(
              situacao: situacao,
              minutos: minutosAtualizado ?? 0,
              onAtualizar: onAtualizar,
            ),
        CampoCartaoEnvio(situacao: situacao, oQue: '"Iniciar atendimento"'),
        if (envioPendente != null && situacao != CampoSituacao.offline)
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
            rotulo: os.endereco,
            distancia: distancia ?? '',
            mostrarAjuda: false,
            onAbrirGps: onAbrirGps,
            botao: botaoGps,
          ),
        if (localizacaoDesligada || etapa == CheckinEtapa.semLocalizacao)
          Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const CampoFaixa(
                tom: CampoTom.erro,
                icone: Icons.gps_off,
                texto: 'Localização desligada',
              ),
              if (etapa != CheckinEtapa.semLocalizacao)
                TextButton.icon(
                  style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
                  onPressed: onAtivarLocalizacao,
                  icon: const Icon(Icons.gps_fixed),
                  label: const Text('Ativar localização'),
                ),
            ],
          ),
        ?cartaoEtapa,
        CampoCartao(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              CampoTopoOs(os: os),
              if (!os.veiculo.vazio) ...[
                const Divider(height: 24),
                CampoGradeVeiculo(os.veiculo),
              ],
              if (os.janela.isNotEmpty || contato != null)
                const Divider(height: 24),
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
              key: const Key('checkin-block'),
              style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
              onPressed: _toque(onNaoFoiPossivel),
              icon: const Icon(Icons.cancel_outlined),
              label: const Text('Não foi possível iniciar'),
            ),
          ),
      ],
      rodape: _rodape(context),
    );
  }
}

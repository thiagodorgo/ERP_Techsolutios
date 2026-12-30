import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/bootstrap/bootstrap_session.dart';
import '../../../core/permissions/mobile_gates.dart';
import '../data/field_vehicle_qr_repository.dart';
import '../domain/field_vehicle_qr.dart';
import '../../../shared/ui/campo_kit.dart';

/// B-PATIO-ETIQUETA-QR F3 (CA-QR-13) — a ficha do veículo aberta pela
/// etiqueta. Tela-modelo: `detalhe_os_view.dart` (cabeçalho, seção Veículo e
/// rodapé), com as peças de `campo_kit.dart`.
///
/// O texto já decodificado chega por [decodedCodes]; quem o lê (a câmera) é
/// outra entrega. A tela não guarda o código nem a ficha no aparelho.
class FieldVehicleQrScreen extends ConsumerStatefulWidget {
  const FieldVehicleQrScreen({
    required this.decodedCodes,
    this.onVoltar,
    super.key,
  });

  final Stream<String> decodedCodes;
  final VoidCallback? onVoltar;

  @override
  ConsumerState<FieldVehicleQrScreen> createState() =>
      _FieldVehicleQrScreenState();
}

class _FieldVehicleQrScreenState extends ConsumerState<FieldVehicleQrScreen> {
  late StreamSubscription<String> _leituras;

  /// O último código consultado e a consulta (de uma sessão) que o recebeu.
  /// Outra sessão tem outra consulta, então o código antigo não vale nela.
  (FieldVehicleQrController, String)? _consultado;

  FieldVehicleQrController get _controller =>
      ref.read(fieldVehicleQrControllerProvider);

  @override
  void initState() {
    super.initState();
    _leituras = widget.decodedCodes.listen(_aoLer);
  }

  @override
  void didUpdateWidget(FieldVehicleQrScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.decodedCodes == widget.decodedCodes) return;
    unawaited(_leituras.cancel());
    _leituras = widget.decodedCodes.listen(_aoLer);
  }

  @override
  void dispose() {
    unawaited(_leituras.cancel());
    super.dispose();
  }

  BootstrapSession? _sessao(AsyncValue<BootstrapSession> bootstrap) =>
      bootstrap.maybeWhen(data: (v) => v, orElse: () => null);

  /// A câmera repete o mesmo código várias vezes por segundo: só a primeira
  /// leitura consulta. Repetir é escolha da pessoa ("Tentar de novo" ou "Ler
  /// outro veículo").
  void _aoLer(String code) {
    final sessao = _sessao(ref.read(bootstrapSessionProvider));
    if (!canReadFieldVehicleQr(sessao)) return;
    if (_consultado == (_controller, code)) return;
    _consultar(code);
  }

  void _consultar(String code) {
    if (_controller.isLoading) return;
    _consultado = (_controller, code);
    unawaited(_controller.onDecodedCode(code));
  }

  void _tentarDeNovo() {
    final consultado = _consultado;
    if (consultado == null || consultado.$1 != _controller) return;
    _consultar(consultado.$2);
  }

  void _lerOutro() {
    _consultado = null;
    _controller.clear();
  }

  @override
  Widget build(BuildContext context) {
    final session = _sessao(ref.watch(bootstrapSessionProvider));
    if (!canReadFieldVehicleQr(session)) return const SizedBox.shrink();

    final controller = ref.watch(fieldVehicleQrControllerProvider);
    if (_consultado?.$1 != controller) _consultado = null;
    return ListenableBuilder(
      listenable: controller,
      builder: (context, _) => _tela(controller),
    );
  }

  Widget _tela(FieldVehicleQrController controller) {
    if (controller.isLoading) {
      return _base(situacao: CampoSituacao.carregando);
    }
    return switch (controller.result) {
      null => _base(
        corpo: const [
          _Aviso(
            icone: Icons.qr_code_scanner,
            titulo: 'Nenhum veículo lido',
            descricao: 'Leia o código da etiqueta para ver a ficha do veículo.',
          ),
        ],
      ),
      FieldVehicleFound(:final vehicle) => _base(
        corpo: _ficha(vehicle),
        lerOutro: true,
      ),
      // Uma resposta só para toda recusa: a tela não diz o motivo.
      FieldVehicleNotFound() => _base(
        corpo: const [
          _Aviso(
            icone: Icons.search_off_outlined,
            titulo: 'Este veículo não está em nenhuma OS sua.',
            descricao: 'Se precisar de ajuda, fale com a central.',
          ),
        ],
        lerOutro: true,
      ),
      FieldVehicleRetryable(reason: FieldVehicleRetryReason.offline) => _base(
        situacao: CampoSituacao.offline,
        corpo: [
          _Aviso(
            icone: Icons.cloud_off_outlined,
            titulo: 'Sem internet para consultar',
            descricao:
                'A ficha do veículo vem da central. Tente de novo quando a internet voltar.',
            botao: CampoBotaoTentar(onPressed: _tentarDeNovo),
          ),
        ],
      ),
      FieldVehicleRetryable(reason: FieldVehicleRetryReason.unavailable) =>
        _base(situacao: CampoSituacao.erro),
      FieldVehicleSessionUnavailable() => _base(
        corpo: const [
          _Aviso(
            icone: Icons.lock_clock_outlined,
            titulo: 'Seu acesso terminou',
            descricao: 'Entre de novo no app para consultar o veículo.',
          ),
        ],
      ),
    };
  }

  Widget _base({
    CampoSituacao situacao = CampoSituacao.normal,
    List<Widget> corpo = const [],
    bool lerOutro = false,
  }) => CampoTela(
    situacao: situacao,
    naFila: 0,
    cabecalho: CampoCabecalho(
      titulo: 'Veículo da etiqueta',
      subtitulo: 'Somente leitura',
      onVoltar: widget.onVoltar,
    ),
    rotuloCarregando: 'Consultando o veículo',
    tituloErro: 'Não foi possível consultar o veículo',
    textoErro:
        'Tente de novo em instantes. Se continuar assim, fale com a central.',
    onTentarDeNovo: _tentarDeNovo,
    corpo: corpo,
    rodape: lerOutro
        ? CampoRodape(
            botao: CampoBotaoPrincipal(
              rotulo: 'Ler outro veículo',
              icone: Icons.qr_code_scanner,
              onPressed: _lerOutro,
            ),
          )
        : null,
  );

  List<Widget> _ficha(FieldVehicle? vehicle) {
    final placa = _texto(vehicle?.plateMasked);
    final modelo = _texto(vehicle?.model);
    final cor = _texto(vehicle?.color);
    if (placa == null && modelo == null && cor == null) {
      return const [
        _Aviso(
          icone: Icons.info_outline,
          titulo: 'Dados do veículo indisponíveis',
          descricao:
              'O veículo está em uma OS sua, mas sem placa, modelo e cor. Fale com a central.',
        ),
      ];
    }
    const semDado = 'Não informado';
    return [
      const CampoFaixa(
        tom: CampoTom.sucesso,
        icone: Icons.check_circle_outline,
        texto: 'Este veículo está em uma OS sua.',
      ),
      const CampoSecao('Veículo'),
      CampoCartao(
        child: Column(
          children: [
            CampoInfoLinha(
              icone: Icons.pin_outlined,
              tom: CampoTom.informacao,
              rotulo: 'Placa',
              valor: placa ?? semDado,
            ),
            CampoInfoLinha(
              icone: Icons.directions_car_outlined,
              rotulo: 'Modelo',
              valor: modelo ?? semDado,
            ),
            CampoInfoLinha(
              icone: Icons.palette_outlined,
              rotulo: 'Cor',
              valor: cor ?? semDado,
            ),
          ],
        ),
      ),
      if (placa != null)
        Text(
          'Por segurança, o final da placa fica oculto.',
          style: Theme.of(context).textTheme.bodySmall,
        ),
    ];
  }

  static String? _texto(String? valor) {
    final limpo = valor?.trim() ?? '';
    return limpo.isEmpty ? null : limpo;
  }
}

/// O [CampoVazio] anunciado pelo leitor de tela quando o resultado muda.
class _Aviso extends StatelessWidget {
  const _Aviso({
    required this.icone,
    required this.titulo,
    required this.descricao,
    this.botao,
  });

  final IconData icone;
  final String titulo;
  final String descricao;
  final Widget? botao;

  @override
  Widget build(BuildContext context) => Semantics(
    liveRegion: true,
    container: true,
    child: CampoVazio(
      icone: icone,
      titulo: titulo,
      descricao: descricao,
      botao: botao,
    ),
  );
}

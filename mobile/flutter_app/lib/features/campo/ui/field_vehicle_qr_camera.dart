import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/permissions/mobile_gates.dart';
import '../../../core/sync/sync_providers.dart';
import '../data/field_vehicle_qr_reader.dart';
import '../data/field_vehicle_qr_repository.dart';
import '../../../shared/ui/campo_kit.dart';
import 'field_vehicle_qr_screen.dart';

/// B-PATIO-ETIQUETA-QR F3 (CA-QR-13, T-QR-14) — ler a etiqueta e ver a ficha.
///
/// Junta a câmera e a [FieldVehicleQrScreen]: enquanto a ficha está aberta, a
/// câmera fica parada; "Ler outro veículo" fecha a ficha e a câmera volta.
class FieldVehicleQrFlow extends ConsumerStatefulWidget {
  const FieldVehicleQrFlow({required this.onVoltar, super.key});

  final VoidCallback onVoltar;

  @override
  ConsumerState<FieldVehicleQrFlow> createState() => _FieldVehicleQrFlowState();
}

class _FieldVehicleQrFlowState extends ConsumerState<FieldVehicleQrFlow> {
  final _codigos = StreamController<String>.broadcast();

  @override
  void dispose() {
    unawaited(_codigos.close());
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final bootstrap = ref.watch(bootstrapSessionProvider);
    final session = bootstrap.maybeWhen(data: (v) => v, orElse: () => null);
    if (!canReadFieldVehicleQr(session)) {
      return CampoTela(
        situacao: bootstrap.isLoading
            ? CampoSituacao.carregando
            : CampoSituacao.semAcesso,
        cabecalho: CampoCabecalho(
          titulo: 'Ler etiqueta',
          onVoltar: widget.onVoltar,
        ),
        rotuloCarregando: 'Abrindo a leitura da etiqueta',
        textoSemAcesso:
            'Seu perfil não pode ler a etiqueta do veículo. Fale com a central.',
        rotuloVoltarSemAcesso: 'Voltar',
        onVoltarSemAcesso: widget.onVoltar,
        corpo: const [],
      );
    }

    final controller = ref.watch(fieldVehicleQrControllerProvider);
    return ListenableBuilder(
      listenable: controller,
      builder: (context, _) {
        final fichaAberta = controller.isLoading || controller.result != null;
        return Stack(
          fit: StackFit.expand,
          children: [
            Offstage(
              offstage: !fichaAberta,
              child: FieldVehicleQrScreen(
                decodedCodes: _codigos.stream,
                onVoltar: widget.onVoltar,
              ),
            ),
            Offstage(
              offstage: fichaAberta,
              child: FieldVehicleQrCamera(
                // Outra sessão começa com outra câmera.
                key: ObjectKey(controller),
                ativa: !fichaAberta,
                onCode: _codigos.add,
                onVoltar: widget.onVoltar,
              ),
            ),
          ],
        );
      },
    );
  }
}

enum _Fase { abrindo, lendo, semPermissao, indisponivel }

/// A câmera em tela cheia, com a moldura e a orientação. Só entrega o texto
/// lido: nenhuma imagem é guardada nem enviada.
class FieldVehicleQrCamera extends ConsumerStatefulWidget {
  const FieldVehicleQrCamera({
    required this.ativa,
    required this.onCode,
    required this.onVoltar,
    super.key,
  });

  /// Falso para a câmera (a ficha está aberta).
  final bool ativa;
  final ValueChanged<String> onCode;
  final VoidCallback onVoltar;

  @override
  ConsumerState<FieldVehicleQrCamera> createState() =>
      _FieldVehicleQrCameraState();
}

class _FieldVehicleQrCameraState extends ConsumerState<FieldVehicleQrCamera>
    with WidgetsBindingObserver {
  late final FieldVehicleQrReader _leitor;
  late final StreamSubscription<String> _leituras;
  late final Widget _imagem;

  _Fase _fase = _Fase.abrindo;
  bool _primeiroPlano = true;
  bool _aberta = false;
  bool _ajustando = false;
  bool _foiAsConfiguracoes = false;
  String? _ultimo;

  @override
  void initState() {
    super.initState();
    _leitor = ref.read(fieldVehicleQrReaderFactoryProvider)();
    _leituras = _leitor.codes.listen(_aoLer);
    _imagem = _leitor.preview();
    final estado = WidgetsBinding.instance.lifecycleState;
    _primeiroPlano = estado == null || estado == AppLifecycleState.resumed;
    WidgetsBinding.instance.addObserver(this);
    unawaited(_ajustar());
  }

  @override
  void didUpdateWidget(FieldVehicleQrCamera oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.ativa == widget.ativa) return;
    // De volta à câmera, a mesma etiqueta pode ser lida de novo.
    if (widget.ativa) _ultimo = null;
    unawaited(_ajustar());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _primeiroPlano = state == AppLifecycleState.resumed;
    // Só a volta das configurações tenta de novo sozinha: o aviso do aparelho
    // também tira o app do primeiro plano, e pediria a permissão sem parar.
    if (_primeiroPlano && _foiAsConfiguracoes) {
      _foiAsConfiguracoes = false;
      _tentarDeNovo();
      return;
    }
    unawaited(_ajustar());
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    unawaited(_leituras.cancel());
    unawaited(_leitor.close());
    super.dispose();
  }

  bool get _querAberta =>
      widget.ativa &&
      _primeiroPlano &&
      (_fase == _Fase.abrindo || _fase == _Fase.lendo);

  /// Leva a câmera ao estado pedido, uma ordem por vez. O pedido pode mudar
  /// enquanto ela abre (a pessoa saiu do app), por isso a repetição.
  Future<void> _ajustar() async {
    if (_ajustando) return;
    _ajustando = true;
    while (mounted && _querAberta != _aberta) {
      if (_aberta) {
        await _leitor.stop();
        _aberta = false;
        if (mounted) setState(() => _fase = _Fase.abrindo);
        continue;
      }
      final abertura = await _leitor.open();
      _aberta = abertura == FieldVehicleQrOpening.opened;
      if (!mounted) break;
      setState(
        () => _fase = switch (abertura) {
          FieldVehicleQrOpening.opened => _Fase.lendo,
          FieldVehicleQrOpening.permissionDenied => _Fase.semPermissao,
          FieldVehicleQrOpening.unavailable => _Fase.indisponivel,
        },
      );
    }
    _ajustando = false;
  }

  void _tentarDeNovo() {
    setState(() => _fase = _Fase.abrindo);
    unawaited(_ajustar());
  }

  Future<void> _abrirConfiguracoes() async {
    _foiAsConfiguracoes = true;
    await ref.read(geolocatorLocationPortProvider).openAppSettings();
  }

  /// A câmera repete o mesmo código várias vezes por segundo: uma leitura só.
  void _aoLer(String value) {
    if (!_querAberta || value == _ultimo) return;
    _ultimo = value;
    widget.onCode(value);
  }

  @override
  Widget build(BuildContext context) {
    final aviso = switch (_fase) {
      _Fase.semPermissao => _aviso(
        icone: Icons.no_photography_outlined,
        titulo: 'A câmera não está liberada',
        descricao:
            'Para ler a etiqueta, permita o uso da câmera nas configurações do aparelho. Nenhuma foto é guardada.',
        rodape: CampoRodape(
          botao: CampoBotaoPrincipal(
            rotulo: 'Abrir configurações',
            icone: Icons.settings_outlined,
            onPressed: () => unawaited(_abrirConfiguracoes()),
          ),
        ),
      ),
      _Fase.indisponivel => _aviso(
        icone: Icons.videocam_off_outlined,
        titulo: 'Câmera indisponível',
        descricao:
            'Não foi possível abrir a câmera. Feche outros aplicativos que usam a câmera e tente de novo.',
      ),
      _ => null,
    };
    return Stack(
      fit: StackFit.expand,
      children: [
        // A imagem continua montada atrás do aviso, pronta para reabrir.
        Offstage(offstage: aviso != null, child: _camera(context)),
        ?aviso,
      ],
    );
  }

  CampoCabecalho _cabecalho() => CampoCabecalho(
    titulo: 'Ler etiqueta',
    subtitulo: 'Etiqueta do veículo',
    onVoltar: widget.onVoltar,
  );

  Widget _aviso({
    required IconData icone,
    required String titulo,
    required String descricao,
    Widget? rodape,
  }) => CampoTela(
    situacao: CampoSituacao.normal,
    cabecalho: _cabecalho(),
    corpo: [
      Semantics(
        liveRegion: true,
        container: true,
        child: CampoVazio(
          icone: icone,
          titulo: titulo,
          descricao: descricao,
          botao: CampoBotaoTentar(onPressed: _tentarDeNovo),
        ),
      ),
    ],
    rodape: rodape,
  );

  Widget _camera(BuildContext context) {
    final c = Theme.of(context).colorScheme;
    final lendo = _fase == _Fase.lendo;
    return Scaffold(
      backgroundColor: c.scrim,
      body: Column(
        children: [
          _cabecalho(),
          Expanded(
            child: Stack(
              fit: StackFit.expand,
              children: [
                ExcludeSemantics(child: _imagem),
                IgnorePointer(
                  child: CustomPaint(
                    painter: _Moldura(
                      sombra: c.scrim.withValues(alpha: 0.55),
                      // Sobre a imagem, o traço é sempre o tom claro do tema.
                      traco: c.brightness == Brightness.light
                          ? c.surface
                          : c.onSurface,
                    ),
                  ),
                ),
                Align(
                  alignment: Alignment.topCenter,
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
                    // Atrás do pedido do aparelho, a pessoa lê para que serve.
                    child: CampoFaixa(
                      tom: CampoTom.informacao,
                      icone: lendo
                          ? Icons.qr_code_scanner
                          : Icons.photo_camera_outlined,
                      texto: lendo
                          ? 'Aponte para o código da etiqueta.'
                          : 'O app usa a câmera para ler a etiqueta do veículo. Nenhuma foto é guardada.',
                    ),
                  ),
                ),
                if (!lendo)
                  Center(
                    child: CircularProgressIndicator(
                      color: c.brightness == Brightness.light
                          ? c.surface
                          : c.onSurface,
                      semanticsLabel: 'Abrindo a câmera',
                    ),
                  ),
              ],
            ),
          ),
        ],
      ),
      bottomNavigationBar: ValueListenableBuilder<bool?>(
        valueListenable: _leitor.torch,
        builder: (context, ligada, _) => !lendo || ligada == null
            ? const SizedBox.shrink()
            : CampoRodape(
                botao: CampoBotaoPrincipal(
                  rotulo: ligada ? 'Desligar lanterna' : 'Ligar lanterna',
                  icone: ligada
                      ? Icons.flashlight_off_outlined
                      : Icons.flashlight_on_outlined,
                  secundario: true,
                  onPressed: () => unawaited(_leitor.toggleTorch()),
                ),
              ),
      ),
    );
  }
}

/// A moldura: o quadro limpo no meio, a sombra em volta e os quatro cantos.
class _Moldura extends CustomPainter {
  const _Moldura({required this.sombra, required this.traco});

  final Color sombra;
  final Color traco;

  @override
  void paint(Canvas canvas, Size size) {
    final lado = (size.shortestSide * 0.68).clamp(0.0, 320.0);
    final quadro = RRect.fromRectAndRadius(
      Rect.fromCenter(
        center: size.center(Offset.zero),
        width: lado,
        height: lado,
      ),
      const Radius.circular(20),
    );
    canvas.drawPath(
      Path()
        ..fillType = PathFillType.evenOdd
        ..addRect(Offset.zero & size)
        ..addRRect(quadro),
      Paint()..color = sombra,
    );

    // Só os cantos: o contorno inteiro recortado por quatro quadrados.
    final canto = lado * 0.2;
    final r = quadro.outerRect.inflate(4);
    final cantos = Path();
    for (final p in [
      r.topLeft,
      r.topRight - Offset(canto, 0),
      r.bottomLeft - Offset(0, canto),
      r.bottomRight - Offset(canto, canto),
    ]) {
      cantos.addRect(p & Size.square(canto));
    }
    canvas
      ..save()
      ..clipPath(cantos)
      ..drawRRect(
        quadro,
        Paint()
          ..color = traco
          ..style = PaintingStyle.stroke
          ..strokeWidth = 5,
      )
      ..restore();
  }

  @override
  bool shouldRepaint(_Moldura old) =>
      old.sombra != sombra || old.traco != traco;
}

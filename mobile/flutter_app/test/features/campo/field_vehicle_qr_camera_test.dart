// B-PATIO-ETIQUETA-QR F3 — T-QR-14, CA-QR-13: a câmera que lê a etiqueta, com
// o leitor dublado. A leitura em aparelho de verdade não é medida aqui.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/features/campo/data/field_vehicle_qr_reader.dart';
import 'package:erp_techsolutions_mobile/features/campo/data/field_vehicle_qr_reader_device.dart';
import 'package:erp_techsolutions_mobile/features/campo/data/field_vehicle_qr_repository.dart';
import 'package:erp_techsolutions_mobile/features/campo/domain/field_vehicle_qr.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/field_vehicle_qr_camera.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/home_screen.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:mobile_scanner/mobile_scanner.dart' show BarcodeFormat;

import '../../capturas/captura_helper.dart'
    show capturaKey, capturar, capturasDir, loadMaterialIcons, loadRoboto;
import '../../support/location_gate_test_support.dart';
import 'campo_test_support.dart';

import '../../support/mobile_access_test_support.dart';

const _placa = 'ABC-1D**';
const _recusa = 'Este veículo não está em nenhuma OS sua.';
const _aponte = 'Aponte para o código da etiqueta.';
const _paraQueServe =
    'O app usa a câmera para ler a etiqueta do veículo. Nenhuma foto é guardada.';
const _semPermissao = 'A câmera não está liberada';
const _indisponivel = 'Câmera indisponível';
const _entrada = Key('home-ler-qr');
const _imagem = Key('imagem-da-camera');

/// A câmera dublada: o teste escolhe como ela abre e o que ela lê.
class _Leitor implements FieldVehicleQrReader {
  final _codigos = StreamController<String>.broadcast(sync: true);
  FutureOr<FieldVehicleQrOpening> Function() aoAbrir = () =>
      FieldVehicleQrOpening.opened;
  bool temLanterna = true;
  int aberturas = 0;
  bool ligada = false;
  bool fechada = false;

  void ver(String codigo) => _codigos.add(codigo);

  @override
  Stream<String> get codes => _codigos.stream;

  @override
  final ValueNotifier<bool?> torch = ValueNotifier(null);

  @override
  Widget preview() => const CustomPaint(key: _imagem, painter: _Etiqueta());

  @override
  Future<FieldVehicleQrOpening> open() async {
    aberturas++;
    final resultado = await aoAbrir();
    ligada = resultado == FieldVehicleQrOpening.opened;
    if (!fechada) torch.value = ligada && temLanterna ? false : null;
    return resultado;
  }

  @override
  Future<void> stop() async {
    ligada = false;
    torch.value = null;
  }

  @override
  Future<void> toggleTorch() async => torch.value = !torch.value!;

  @override
  Future<void> close() async {
    fechada = true;
    ligada = false;
  }
}

/// Uma etiqueta desenhada no lugar da imagem da câmera.
class _Etiqueta extends CustomPainter {
  const _Etiqueta();

  @override
  void paint(Canvas canvas, Size size) {
    canvas.drawRect(
      Offset.zero & size,
      Paint()
        ..shader = const LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [Color(0xFF8A9099), Color(0xFF3E444C)],
        ).createShader(Offset.zero & size),
    );
    final papel = Rect.fromCenter(
      center: size.center(Offset.zero),
      width: 210,
      height: 210,
    );
    canvas.drawRect(papel, Paint()..color = const Color(0xFFF7F7F2));
    final preto = Paint()..color = const Color(0xFF16181B);
    const casas = 21;
    final m = 170 / casas;
    final origem = papel.topLeft + const Offset(20, 20);
    bool olho(int x, int y) {
      final dx = x > 13 ? x - 14 : x;
      final dy = y > 13 ? y - 14 : y;
      final borda = dx == 0 || dx == 6 || dy == 0 || dy == 6;
      return borda || (dx > 1 && dx < 5 && dy > 1 && dy < 5);
    }

    for (var y = 0; y < casas; y++) {
      for (var x = 0; x < casas; x++) {
        final noOlho =
            (x < 7 && y < 7) || (x > 13 && y < 7) || (x < 7 && y > 13);
        final cheio = noOlho ? olho(x, y) : (x * 7 + y * 5 + x * y) % 3 == 0;
        if (cheio) {
          canvas.drawRect(
            origem + Offset(x * m, y * m) & Size(m + 0.3, m + 0.3),
            preto,
          );
        }
      }
    }
  }

  @override
  bool shouldRepaint(_Etiqueta old) => false;
}

class _Transporte implements HttpClientAdapter {
  FutureOr<ResponseBody> Function() responder = () => _json(200, {
    'data': {
      'attendedVehicle': {
        'plateMasked': _placa,
        'model': 'VW Nivus 2023',
        'color': 'Prata',
      },
    },
  });
  final codigos = <Object?>[];

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    codigos.add((options.data as Map)['code']);
    return responder();
  }

  @override
  void close({bool force = false}) {}
}

ResponseBody _json(int status, Object body) => ResponseBody.fromString(
  jsonEncode(body),
  status,
  headers: {
    Headers.contentTypeHeader: [Headers.jsonContentType],
  },
);

BootstrapSession _sessao({
  String papel = 'field_technician',
  Set<String> chaves = const {
    'work_orders:read',
    'mobile:tow:access',
    'expense_report:read_own',
  },
}) => BootstrapSession(
  mobileAppAllowed: true,
  screenAccess: towMobileScreenAccess,
  activeTenant: const TenantContext(
    tenantId: gateTenant,
    displayName: gateOrganizationName,
  ),
  user: AuthenticatedUser(
    userId: gateUser,
    email: 'guincheiro.portao@exemplo.com',
    tenantRole: papel,
    tenantRoles: [papel],
    scope: 'tenant',
  ),
  enabledModules: const [
    EnabledModule(id: 'work_orders', title: 'OS', route: '/os'),
  ],
  permissions: PermissionSet(chaves),
);

/// O Início lê a sessão por aqui; é a mesma do resto do app.
class _Bootstrap extends BootstrapNotifier {
  _Bootstrap(this.mundo);

  final _Mundo mundo;

  @override
  Future<BootstrapSession> build() => mundo.bootstrap.future;
}

class _Mundo extends GateWorld {
  _Mundo() : super(accepted: true, cacheBootstrap: true);

  final transporte = _Transporte();
  final leitores = <_Leitor>[];
  void Function(_Leitor)? preparar;

  late final GoRouter _router;

  _Leitor get leitor => leitores.last;

  void entrar([BootstrapSession? sessao]) {
    auth.complete(gateAuthState());
    bootstrap.complete(sessao ?? _sessao());
  }

  @override
  List<Override> get overrides => [
    ...super.overrides,
    fieldVehicleQrReaderFactoryProvider.overrideWithValue(() {
      final novo = _Leitor();
      preparar?.call(novo);
      leitores.add(novo);
      return novo;
    }),
    bootstrapNotifierProvider.overrideWith(() => _Bootstrap(this)),
    // A mesma ligação da produção, com o transporte trocado.
    fieldVehicleQrControllerProvider.overrideWith((ref) {
      final chave = ref.watch(sessionKeyProvider);
      final notifier = ref.read(authStateProvider.notifier);
      final client = Dio(BaseOptions(baseUrl: 'https://erp.example'))
        ..httpClientAdapter = transporte;
      final controller = FieldVehicleQrController(
        FieldVehicleQrRepository(client),
        sessionIsCurrent: () =>
            chave != null && notifier.liveSessionKey == chave,
      );
      ref.onDispose(() {
        controller.dispose();
        client.close(force: true);
      });
      return controller;
    }),
  ];

  /// O Início e, por cima dele, a leitura, num aparelho de 390 × 812.
  Future<void> montar(
    WidgetTester t, {
    BootstrapSession? sessao,
    ThemeData? tema,
    bool lendo = true,
  }) async {
    entrar(sessao);
    t.view.physicalSize = const Size(390, 812);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    _router = GoRouter(
      routes: [
        GoRoute(path: '/', builder: (_, _) => const HomeScreen(modoDev: false)),
        GoRoute(
          path: fieldVehicleQrRoutePath,
          builder: (context, _) => FieldVehicleQrFlow(onVoltar: context.pop),
        ),
      ],
    );
    addTearDown(_router.dispose);
    await t.pumpWidget(
      ProviderScope(
        overrides: [...overrides, towMobileScreenOverride],
        child: RepaintBoundary(
          key: capturaKey,
          child: MaterialApp.router(
            debugShowCheckedModeBanner: false,
            theme: tema ?? ErpMobileTheme.light(),
            routerConfig: _router,
          ),
        ),
      ),
    );
    await assentar(t);
    if (lendo) await abrirPeloEndereco(t);
  }

  /// Vai direto ao endereço da leitura, sem passar pela entrada.
  Future<void> abrirPeloEndereco(WidgetTester t) async {
    unawaited(_router.push(fieldVehicleQrRoutePath));
    await assentar(t);
  }

  /// Sem `pumpAndSettle`: abrir a câmera mostra um indicador que não para.
  Future<void> assentar(WidgetTester t) async {
    for (var i = 0; i < 30; i++) {
      await t.pump(const Duration(milliseconds: 20));
    }
  }

  Future<void> ver(WidgetTester t, String codigo) async {
    leitor.ver(codigo);
    await assentar(t);
  }

  Future<void> ciclo(WidgetTester t, List<AppLifecycleState> estados) async {
    for (final estado in estados) {
      t.binding.handleAppLifecycleStateChanged(estado);
    }
    await assentar(t);
  }
}

const _sair = [
  AppLifecycleState.inactive,
  AppLifecycleState.hidden,
  AppLifecycleState.paused,
];
const _voltar = [
  AppLifecycleState.hidden,
  AppLifecycleState.inactive,
  AppLifecycleState.resumed,
];

/// Os atalhos ficam abaixo da dobra do Início.
Future<void> _rolarAte(WidgetTester t, Key chave) async {
  await t.scrollUntilVisible(
    find.byKey(chave),
    200,
    scrollable: find.byType(Scrollable).first,
  );
  await t.ensureVisible(find.byKey(chave));
  await t.pump();
}

/// Só para a imagem: no teste, o rótulo dos botões não herda a Roboto.
ThemeData _comRotuloLegivel(ThemeData base) {
  ButtonStyle? roboto(ButtonStyle? estilo) => estilo?.copyWith(
    textStyle: WidgetStatePropertyAll(
      estilo.textStyle?.resolve({})?.copyWith(fontFamily: 'Roboto'),
    ),
  );
  return base.copyWith(
    filledButtonTheme: FilledButtonThemeData(
      style: roboto(base.filledButtonTheme.style),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: roboto(base.outlinedButtonTheme.style),
    ),
  );
}

const _prefixoQr = 'v1.MTIzNDU2NzgtMTIzNC00MTIzLTgxMjMtMTIzNDU2Nzg5MDEy.';
const _qrA = '${_prefixoQr}AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const _qrB = '${_prefixoQr}BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

void main() {
  // Nasce dentro do teste: as respostas dele andam no relógio do teste.
  _Mundo? mundo;
  _Mundo m() => mundo ??= _Mundo();
  setUp(() => mundo = null);
  setUpAll(loadRoboto);

  testWidgets('app de produção: do Início à câmera, à ficha e de volta', (
    t,
  ) async {
    m().entrar();
    final c = await pumpGateApp(t, m());
    expect(gateRoute(c), '/');
    await _rolarAte(t, _entrada);
    await t.tap(find.byKey(_entrada));
    await m().assentar(t);
    expect(find.text(_aponte), findsOneWidget);
    expect(m().leitor.ligada, isTrue);

    await m().ver(t, _qrA);
    expect(m().transporte.codigos, [_qrA]);
    expect(find.text(_placa), findsOneWidget);

    await t.tap(find.byTooltip('Voltar'));
    await m().assentar(t);
    expect(find.byType(HomeScreen), findsOneWidget);
    expect(m().leitor.fechada, isTrue);
  });

  final semAcesso = <String, BootstrapSession>{
    'papel de escritório': _sessao(papel: 'manager'),
    'sem ler OS': _sessao(
      chaves: const {'mobile:tow:access', 'expense_report:read_own'},
    ),
    'sem acesso ao guincho': _sessao(
      chaves: const {'work_orders:read', 'expense_report:read_own'},
    ),
  };
  semAcesso.forEach((caso, sessao) {
    testWidgets('$caso: sem a entrada no Início e sem câmera', (t) async {
      await m().montar(t, sessao: sessao, lendo: false);
      await _rolarAte(t, const Key('home-despesas'));
      expect(find.byKey(_entrada), findsNothing);
      await m().abrirPeloEndereco(t);
      expect(find.text('Acesso não permitido'), findsOneWidget);
      expect(m().leitores, isEmpty);
    });
  });

  testWidgets('abrindo: explica para que serve a câmera e depois lê', (
    t,
  ) async {
    final resposta = Completer<FieldVehicleQrOpening>();
    m().preparar = (l) => l.aoAbrir = () => resposta.future;
    await m().montar(t);
    expect(find.text(_paraQueServe), findsOneWidget);
    expect(find.text(_aponte), findsNothing);

    // O pedido do aparelho tira o app do primeiro plano e o devolve.
    await m().ciclo(t, [AppLifecycleState.inactive]);
    resposta.complete(FieldVehicleQrOpening.opened);
    await m().ciclo(t, [AppLifecycleState.resumed]);
    expect(find.text(_aponte), findsOneWidget);
    expect(find.byKey(_imagem), findsOneWidget);
    expect(m().leitor.ligada, isTrue);
    esperarAlvosDe44(t);
  });

  testWidgets('leitura repetida gera uma leitura; a ficha para a câmera', (
    t,
  ) async {
    await m().montar(t);
    for (var i = 0; i < 5; i++) {
      m().leitor.ver(_qrA);
    }
    await m().assentar(t);
    expect(m().transporte.codigos, [_qrA]);
    expect(find.text(_placa), findsOneWidget);
    expect(m().leitor.ligada, isFalse, reason: 'ficha aberta');
    expect(find.byKey(_imagem), findsNothing);

    // Um código atrasado não troca a ficha aberta.
    await m().ver(t, _qrB);
    expect(m().transporte.codigos, [_qrA]);

    await t.tap(find.text('Ler outro veículo'));
    await m().assentar(t);
    expect(find.text(_aponte), findsOneWidget);
    expect(m().leitor.ligada, isTrue);
    expect(m().leitor.aberturas, 2);
    await m().ver(t, _qrA);
    expect(m().transporte.codigos, [_qrA, _qrA]);
  });

  testWidgets('a câmera sozinha entrega cada código uma vez', (t) async {
    final lidos = <String>[];
    await t.pumpWidget(
      ProviderScope(
        overrides: [
          fieldVehicleQrReaderFactoryProvider.overrideWithValue(() {
            final novo = _Leitor();
            m().leitores.add(novo);
            return novo;
          }),
        ],
        child: MaterialApp(
          theme: ErpMobileTheme.light(),
          home: FieldVehicleQrCamera(
            ativa: true,
            onCode: lidos.add,
            onVoltar: () {},
          ),
        ),
      ),
    );
    await m().assentar(t);
    for (final codigo in ['a', 'a', 'a', 'b', 'b']) {
      m().leitor.ver(codigo);
    }
    expect(lidos, ['a', 'b']);
  });

  testWidgets('código que não é da etiqueta: a mesma recusa', (t) async {
    await m().montar(t);
    for (final codigo in ['https://exemplo.com', '']) {
      await m().ver(t, codigo);
      expect(find.text(_recusa), findsOneWidget);
      expect(find.textContaining('motivo'), findsNothing);
      expect(find.textContaining('exemplo.com'), findsNothing);
      await t.tap(find.text('Ler outro veículo'));
      await m().assentar(t);
    }
    expect(m().transporte.codigos, isEmpty);
  });

  testWidgets('T-QR-14: etiqueta bem formada de outra OS não abre ficha', (
    t,
  ) async {
    await m().montar(t);
    m().transporte.responder = () => _json(404, {
      'error': {'code': 'FIELD_VEHICLE_NOT_FOUND', 'message': _recusa},
    });
    await m().ver(t, _qrA);
    expect(m().transporte.codigos, [_qrA]);
    expect(find.text(_recusa), findsOneWidget);
    expect(find.text(_placa), findsNothing);
    expect(find.textContaining(_qrA), findsNothing);
    await t.tap(find.text('Ler outro veículo'));
    await m().assentar(t);
    expect(m().leitor.ligada, isTrue);
    m().transporte.responder = () => _json(200, {
      'data': {'attendedVehicle': null},
    });
    await m().ver(t, _qrB);
    expect(m().transporte.codigos, [_qrA, _qrB]);
    expect(find.text('Dados do veículo indisponíveis'), findsOneWidget);
  });

  testWidgets('permissão negada: não insiste e leva às configurações', (
    t,
  ) async {
    m().preparar = (l) =>
        l.aoAbrir = () => FieldVehicleQrOpening.permissionDenied;
    await m().montar(t);
    expect(find.text(_semPermissao), findsOneWidget);
    expect(find.byKey(_imagem), findsNothing);
    m().leitor.ver(_qrA);
    await m().assentar(t);
    expect(m().transporte.codigos, isEmpty);
    esperarAlvosDe44(t);

    // O fechamento do aviso do aparelho não pede de novo.
    await m().ciclo(t, [AppLifecycleState.inactive, AppLifecycleState.resumed]);
    expect(m().leitor.aberturas, 1);

    await t.tap(find.text('Abrir configurações'));
    await m().ciclo(t, _sair);
    expect(m().port.appSettingsCalls, 1);
    m().leitor.aoAbrir = () => FieldVehicleQrOpening.opened;
    await m().ciclo(t, _voltar);
    expect(m().leitor.aberturas, 2);
    expect(find.text(_aponte), findsOneWidget);
  });

  testWidgets('câmera indisponível: avisa e tenta de novo', (t) async {
    m().preparar = (l) => l.aoAbrir = () => FieldVehicleQrOpening.unavailable;
    await m().montar(t);
    expect(find.text(_indisponivel), findsOneWidget);
    expect(find.text('Abrir configurações'), findsNothing);
    esperarAlvosDe44(t);

    m().leitor.aoAbrir = () => FieldVehicleQrOpening.opened;
    await t.tap(find.text('Tentar de novo'));
    await m().assentar(t);
    expect(find.text(_aponte), findsOneWidget);
  });

  testWidgets('segundo plano para a câmera; a volta reabre', (t) async {
    await m().montar(t);
    await m().ciclo(t, _sair);
    expect(m().leitor.ligada, isFalse);
    await m().ver(t, _qrA);
    expect(m().transporte.codigos, isEmpty);
    await m().ciclo(t, _voltar);
    expect(m().leitor.ligada, isTrue);
    expect(find.text(_aponte), findsOneWidget);
  });

  testWidgets('sair do app enquanto a câmera abre não a deixa ligada', (
    t,
  ) async {
    final resposta = Completer<FieldVehicleQrOpening>();
    m().preparar = (l) => l.aoAbrir = () => resposta.future;
    await m().montar(t);
    await m().ciclo(t, _sair);
    resposta.complete(FieldVehicleQrOpening.opened);
    await m().assentar(t);
    expect(m().leitor.ligada, isFalse);
  });

  testWidgets('com a ficha aberta, voltar ao app não religa a câmera', (
    t,
  ) async {
    await m().montar(t);
    await m().ver(t, _qrA);
    await m().ciclo(t, [..._sair, ..._voltar]);
    expect(m().leitor.ligada, isFalse);
    expect(m().leitor.aberturas, 1);
  });

  testWidgets('sair da tela solta a câmera', (t) async {
    await m().montar(t);
    await t.tap(find.byTooltip('Voltar'));
    await m().assentar(t);
    expect(find.byType(HomeScreen), findsOneWidget);
    expect(m().leitor.fechada, isTrue);
  });

  testWidgets('lanterna: liga, desliga e some sem o recurso', (t) async {
    await m().montar(t);
    await t.tap(find.text('Ligar lanterna'));
    await m().assentar(t);
    expect(m().leitor.torch.value, isTrue);
    await t.tap(find.text('Desligar lanterna'));
    await m().assentar(t);
    expect(m().leitor.torch.value, isFalse);
    m().leitor.torch.value = null;
    await m().assentar(t);
    expect(find.textContaining('lanterna'), findsNothing);
  });

  // O leitor de verdade, com o canal do aparelho dublado.
  group('leitor do aparelho', () {
    const metodo = MethodChannel(
      'dev.steenbakker.mobile_scanner/scanner/method',
    );
    const eventos = EventChannel(
      'dev.steenbakker.mobile_scanner/scanner/event',
    );
    const giro = EventChannel(
      'dev.steenbakker.mobile_scanner/scanner/deviceOrientation',
    );
    MockStreamHandlerEventSink? camera;
    late List<MethodCall> chamadas;

    Future<FieldVehicleQrReader> preparar(
      WidgetTester t, {
      bool permitida = true,
      String? falha,
    }) async {
      chamadas = [];
      final canais = t.binding.defaultBinaryMessenger;
      canais.setMockMethodCallHandler(metodo, (chamada) async {
        chamadas.add(chamada);
        return switch (chamada.method) {
          'state' => 2,
          'request' => permitida,
          'start' when falha != null => throw PlatformException(code: falha),
          'start' => {
            'textureId': 1,
            'cameraDirection': 1,
            'currentTorchState': 0,
            'numberOfCameras': 1,
            'size': {'width': 720.0, 'height': 1280.0},
            'handlesCropAndRotation': true,
            'naturalDeviceOrientation': 'PORTRAIT_UP',
            'sensorOrientation': 90,
            'initialDeviceOrientation': 'PORTRAIT_UP',
          },
          _ => null,
        };
      });
      canais.setMockStreamHandler(
        eventos,
        MockStreamHandler.inline(
          onListen: (_, sink) {
            camera = sink;
          },
        ),
      );
      canais.setMockStreamHandler(
        giro,
        MockStreamHandler.inline(onListen: (_, _) {}),
      );
      addTearDown(() {
        canais.setMockMethodCallHandler(metodo, null);
        canais.setMockStreamHandler(eventos, null);
        canais.setMockStreamHandler(giro, null);
      });
      final leitor = createFieldVehicleQrReader();
      await t.pumpWidget(
        Directionality(
          textDirection: TextDirection.ltr,
          child: leitor.preview(),
        ),
      );
      return leitor;
    }

    /// Espera uma resposta do canal bombeando quadros do teste.
    Future<T> pronto<T>(WidgetTester t, Future<T> pedido) async {
      late T resposta;
      var chegou = false;
      unawaited(
        pedido.then((valor) {
          resposta = valor;
          chegou = true;
        }),
      );
      for (var i = 0; i < 20 && !chegou; i++) {
        await t.pump(const Duration(milliseconds: 20));
      }
      expect(chegou, isTrue, reason: 'o canal não respondeu');
      return resposta;
    }

    testWidgets('abre só para QR, sem imagem, e entrega o texto', (t) async {
      final leitor = await preparar(t);
      final lidos = <String>[];
      final escuta = leitor.codes.listen(lidos.add);
      expect(await pronto(t, leitor.open()), FieldVehicleQrOpening.opened);
      final inicio = chamadas.singleWhere((c) => c.method == 'start');
      expect((inicio.arguments as Map)['returnImage'], isFalse);
      expect((inicio.arguments as Map)['formats'], [
        BarcodeFormat.qrCode.rawValue,
      ]);
      expect(leitor.torch.value, isFalse);

      for (final texto in ['etiqueta', null]) {
        camera!.success({
          'name': 'barcode',
          'data': [
            {'rawValue': texto, 'format': 256, 'type': 7},
          ],
        });
      }
      await t.pump();
      expect(lidos, ['etiqueta', '']);

      await pronto(t, leitor.stop());
      expect(chamadas.last.method, 'stop');
      expect(leitor.torch.value, isNull);
      unawaited(escuta.cancel());
      await t.pumpWidget(const SizedBox());
      await pronto(t, leitor.close());
    });

    testWidgets('permissão negada, sem câmera e falha não lançam', (t) async {
      for (final (permitida, falha, esperado) in [
        (false, null, FieldVehicleQrOpening.permissionDenied),
        (
          true,
          'MOBILE_SCANNER_NO_CAMERA_ERROR',
          FieldVehicleQrOpening.unavailable,
        ),
        (true, 'QUALQUER_FALHA', FieldVehicleQrOpening.unavailable),
      ]) {
        final leitor = await preparar(t, permitida: permitida, falha: falha);
        expect(await pronto(t, leitor.open()), esperado);
        await t.pump();
        expect(find.byType(Text), findsNothing, reason: 'aviso em inglês');
        await t.pumpWidget(const SizedBox());
        await pronto(t, leitor.close());
      }
    });
  });

  group('biblioteca da câmera', () {
    Iterable<File> fontes() => Directory('lib')
        .listSync(recursive: true)
        .whereType<File>()
        .where((f) => f.path.endsWith('.dart'));

    test('só o leitor do aparelho a importa, e o navegador não', () {
      final quemImporta = [
        for (final f in fontes())
          if (f.readAsStringSync().contains('package:mobile_scanner'))
            f.uri.pathSegments.last,
      ];
      expect(quemImporta, ['field_vehicle_qr_reader_device.dart']);
      final quemCita = [
        for (final f in fontes())
          if (f.readAsStringSync().contains(
            'field_vehicle_qr_reader_device.dart',
          ))
            f.uri.pathSegments.last,
      ];
      expect(quemCita, ['field_vehicle_qr_reader.dart']);
      expect(
        File(
          'lib/features/campo/data/field_vehicle_qr_reader.dart',
        ).readAsStringSync().replaceAll('\r\n', '\n'),
        contains(
          "import 'field_vehicle_qr_reader_none.dart'\n"
          "    if (dart.library.io) 'field_vehicle_qr_reader_device.dart';",
        ),
      );
    });

    test('versão exata e leitor embarcado, sem baixar modelo', () {
      expect(
        File('pubspec.yaml').readAsLinesSync(),
        contains('  mobile_scanner: 7.5.1'),
      );
      expect(
        File('android/gradle.properties').readAsStringSync(),
        isNot(contains('useUnbundled')),
      );
    });

    test('permissão declarada, com o motivo em português no iOS', () {
      expect(
        File('android/app/src/main/AndroidManifest.xml').readAsStringSync(),
        contains('android.permission.CAMERA"'),
      );
      expect(
        File('ios/Runner/Info.plist').readAsStringSync(),
        matches(
          RegExp(
            r'<key>NSCameraUsageDescription</key>\s*<string>A câmera é usada para ler a etiqueta',
          ),
        ),
      );
    });
  });

  // Encaixe em 390×812 nos três temas; com ERP_CAPTURAS_DIR, grava o PNG.
  temasCampo.forEach((nome, criar) {
    testWidgets('tema $nome: entrada, leitura e avisos cabem', (t) async {
      if (capturasDir != null) {
        await t.runAsync(loadMaterialIcons);
      }
      final sufixo = nome.replaceAll(' ', '-');
      await m().montar(
        t,
        lendo: false,
        tema: capturasDir == null ? criar() : _comRotuloLegivel(criar()),
      );
      await _rolarAte(t, _entrada);
      expect(t.getSize(find.byKey(_entrada)).height, greaterThanOrEqualTo(48));
      await capturar(t, 'eacampo-2812-entrada-$sufixo', pixelRatio: 1);

      final abrindo = Completer<FieldVehicleQrOpening>();
      m().preparar = (l) => l.aoAbrir = () => abrindo.future;
      await t.tap(find.byKey(_entrada));
      await m().assentar(t);
      await capturar(t, 'eacampo-2812-abrindo-$sufixo', pixelRatio: 1);
      abrindo.complete(FieldVehicleQrOpening.opened);
      await m().assentar(t);
      await capturar(t, 'eacampo-2812-lendo-$sufixo', pixelRatio: 1);

      for (final (abertura, rotulo) in [
        (FieldVehicleQrOpening.permissionDenied, 'permissao-negada'),
        (FieldVehicleQrOpening.unavailable, 'indisponivel'),
      ]) {
        await m().ciclo(t, _sair);
        m().leitor.aoAbrir = () => abertura;
        await m().ciclo(t, _voltar);
        await capturar(t, 'eacampo-2812-$rotulo-$sufixo', pixelRatio: 1);
        m().leitor.aoAbrir = () => FieldVehicleQrOpening.opened;
        await t.tap(find.text('Tentar de novo'));
        await m().assentar(t);
      }
      expect(t.takeException(), isNull);
    });
  });
}

// B-PATIO-ETIQUETA-QR F3 — T-QR-13 (tela), CA-QR-13: a ficha do veículo a
// partir do texto já lido da etiqueta, entregue por injeção (sem câmera).
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/permissions/mobile_gates.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/campo/data/field_vehicle_qr_repository.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/field_vehicle_qr_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../capturas/captura_helper.dart'
    show capturaKey, capturar, capturasDir, loadMaterialIcons, loadRoboto;
import 'campo_test_support.dart';

const _placa = 'ABC-1D**';
const _recusa = 'Este veículo não está em nenhuma OS sua.';
const _vazio = 'Nenhum veículo lido';

Map<String, Object?> _ok({
  String? placa = _placa,
  String? modelo = 'VW Nivus 2023',
  String? cor = 'Prata',
}) => {
  'data': {
    'attendedVehicle': {'plateMasked': placa, 'model': modelo, 'color': cor},
  },
};

ResponseBody _json(int status, Object body) => ResponseBody.fromString(
  jsonEncode(body),
  status,
  headers: {
    Headers.contentTypeHeader: [Headers.jsonContentType],
  },
);

class _Transporte implements HttpClientAdapter {
  FutureOr<ResponseBody> Function(RequestOptions) responder = (_) =>
      _json(200, _ok());
  final codigos = <Object?>[];

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    codigos.add((options.data as Map)['code']);
    return responder(options);
  }

  @override
  void close({bool force = false}) {}
}

AuthState _entrou(String pessoa) => AuthState(
  status: AuthStatus.authenticated,
  session: AuthSession(
    tokens: AuthTokens(accessToken: 'tok-$pessoa', expiresAt: DateTime(2099)),
    user: AuthUser(
      sub: pessoa,
      email: '$pessoa@exemplo.com',
      tenantId: 'org-1',
      tenantRole: 'field_technician',
      tenantRoles: const ['field_technician'],
      permissions: const [],
      scope: 'tenant',
    ),
  ),
);

class _Auth extends AuthNotifier {
  @override
  Future<AuthState> build() async => _entrou('pessoa-1');

  void trocar(String pessoa) => state = AsyncValue.data(_entrou(pessoa));
}

BootstrapSession _sessao({
  String papel = 'field_technician',
  Set<String> chaves = const {'work_orders:read', 'mobile:tow:access'},
  String modulo = 'work_orders',
}) => BootstrapSession(
  activeTenant: const TenantContext(tenantId: 'org-1', displayName: 'Exemplo'),
  user: AuthenticatedUser(
    userId: 'pessoa-1',
    email: 'pessoa-1@exemplo.com',
    tenantRole: papel,
    tenantRoles: [papel],
    scope: 'tenant',
  ),
  enabledModules: [EnabledModule(id: modulo, title: 'OS', route: '/os')],
  permissions: PermissionSet(chaves),
);

class _Mundo {
  final transporte = _Transporte();
  final leituras = StreamController<String>.broadcast();
  final auth = _Auth();

  Future<void> montar(
    WidgetTester tester, {
    BootstrapSession? sessao,
    ThemeData? tema,
    VoidCallback? onVoltar,
  }) async {
    tester.view.physicalSize = const Size(390, 812);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    addTearDown(leituras.close);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          authStateProvider.overrideWith(() => auth),
          bootstrapSessionProvider.overrideWith(
            (ref) async => sessao ?? _sessao(),
          ),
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
        ],
        child: RepaintBoundary(
          key: capturaKey,
          child: MaterialApp(
            debugShowCheckedModeBanner: false,
            theme: tema ?? ErpMobileTheme.light(),
            home: FieldVehicleQrScreen(
              decodedCodes: leituras.stream,
              onVoltar: onVoltar,
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  Future<void> ler(WidgetTester tester, String codigo) async {
    leituras.add(codigo);
    await tester.pumpAndSettle();
  }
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

Never _semRede(RequestOptions r) =>
    throw DioException.connectionError(requestOptions: r, reason: '');

const _prefixoQr = 'v1.MTIzNDU2NzgtMTIzNC00MTIzLTgxMjMtMTIzNDU2Nzg5MDEy.';
const _qrA = '${_prefixoQr}AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const _qrB = '${_prefixoQr}BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const _qrC = '${_prefixoQr}CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

void main() {
  late _Mundo m;
  setUp(() => m = _Mundo());

  testWidgets('vazio: antes da leitura não há ficha nem consulta', (t) async {
    await m.montar(t);
    expect(find.text(_vazio), findsOneWidget);
    expect(find.text('Ler outro veículo'), findsNothing);
    expect(m.transporte.codigos, isEmpty);
  });

  testWidgets('ficha: placa, modelo e cor da resposta', (t) async {
    await m.montar(t);
    await m.ler(t, _qrA);
    expect(m.transporte.codigos, [_qrA]);
    for (final texto in [_placa, 'VW Nivus 2023', 'Prata']) {
      expect(find.text(texto), findsOneWidget);
    }
    expect(find.textContaining(_qrA), findsNothing);
    esperarAlvosDe44(t);
  });

  testWidgets('carregando: leitura repetida gera uma consulta só', (t) async {
    final resposta = Completer<ResponseBody>();
    m.transporte.responder = (_) => resposta.future;
    await m.montar(t);
    for (final codigo in [_qrA, _qrA, _qrB]) {
      m.leituras.add(codigo);
    }
    await t.pumpAndSettle();
    expect(find.bySemanticsLabel('Consultando o veículo'), findsOneWidget);
    expect(m.transporte.codigos, [_qrA]);

    resposta.complete(_json(200, _ok()));
    await t.pumpAndSettle();
    expect(find.text(_placa), findsOneWidget);

    // A câmera continua vendo a mesma etiqueta depois da resposta.
    await m.ler(t, _qrA);
    await m.ler(t, _qrA);
    expect(m.transporte.codigos, [_qrA]);

    // Outra etiqueta é outra consulta, inclusive a ignorada durante a espera.
    m.transporte.responder = (_) => _json(200, _ok(placa: 'XYZ-9K**'));
    await m.ler(t, _qrB);
    expect(m.transporte.codigos, [_qrA, _qrB]);
    expect(find.text('XYZ-9K**'), findsOneWidget);
    expect(find.text(_placa), findsNothing);
  });

  testWidgets('ler outro limpa a ficha e aceita a mesma etiqueta', (t) async {
    await m.montar(t);
    await m.ler(t, _qrA);
    await t.tap(find.text('Ler outro veículo'));
    await t.pumpAndSettle();
    expect(find.text(_vazio), findsOneWidget);
    expect(find.text(_placa), findsNothing);
    await m.ler(t, _qrA);
    expect(m.transporte.codigos, [_qrA, _qrA]);
    expect(find.text(_placa), findsOneWidget);
  });

  testWidgets('dados nulos: sem projeção ou com tudo vazio', (t) async {
    m.transporte.responder = (_) => _json(200, {
      'data': {'attendedVehicle': null},
    });
    await m.montar(t);
    await m.ler(t, _qrA);
    expect(find.text('Dados do veículo indisponíveis'), findsOneWidget);

    m.transporte.responder = (_) =>
        _json(200, _ok(placa: null, modelo: ' ', cor: null));
    await m.ler(t, _qrB);
    expect(find.text('Dados do veículo indisponíveis'), findsOneWidget);

    m.transporte.responder = (_) => _json(200, _ok(cor: null));
    await m.ler(t, _qrC);
    expect(find.text(_placa), findsOneWidget);
    expect(find.text('Não informado'), findsOneWidget);
  });

  testWidgets('recusa uniforme: o mesmo texto, sem o motivo', (t) async {
    await m.montar(t);
    List<String?> textos() =>
        t.widgetList<Text>(find.byType(Text)).map((w) => w.data).toList();
    final vistos = <List<String?>>[];
    for (final (motivo, etiqueta) in [
      ('assinatura', _qrA),
      ('outra organização', _qrC),
      ('OS de outro operador', _qrB),
      ('', _qrA),
    ]) {
      m.transporte.responder = (_) => _json(404, {
        'error': {'code': 'X-$motivo', 'message': 'motivo $motivo'},
      });
      await m.ler(t, etiqueta);
      expect(find.text(_recusa), findsOneWidget);
      expect(find.textContaining('motivo'), findsNothing);
      expect(find.textContaining('outro operador'), findsNothing);
      expect(find.text(_placa), findsNothing);
      expect(find.text('Tentar de novo'), findsNothing);
      vistos.add(textos());
    }
    expect(vistos[1], vistos[0]);
    expect(vistos[2], vistos[0]);
    expect(vistos[3], vistos[0]);
  });

  testWidgets('sem internet: avisa e tenta de novo a mesma etiqueta', (
    t,
  ) async {
    m.transporte.responder = _semRede;
    await m.montar(t);
    await m.ler(t, _qrA);
    expect(find.text('Sem conexão'), findsOneWidget);
    expect(find.text('Sem internet para consultar'), findsOneWidget);
    esperarAlvosDe44(t);
    await m.ler(t, _qrA);
    expect(m.transporte.codigos, [_qrA], reason: 'só a pessoa repete');

    m.transporte.responder = (_) => _json(200, _ok());
    await t.tap(find.text('Tentar de novo'));
    await t.pumpAndSettle();
    expect(m.transporte.codigos, [_qrA, _qrA]);
    expect(find.text(_placa), findsOneWidget);
    expect(find.text('Sem conexão'), findsNothing);
  });

  testWidgets('erro da central: mensagem simples e tentar de novo', (t) async {
    m.transporte.responder = (_) => _json(503, {'error': 'stack interno'});
    await m.montar(t);
    await m.ler(t, _qrA);
    expect(find.text('Não foi possível consultar o veículo'), findsOneWidget);
    expect(find.textContaining('stack'), findsNothing);

    m.transporte.responder = (_) => _json(200, _ok());
    await t.tap(find.text('Tentar de novo'));
    await t.pumpAndSettle();
    expect(find.text(_placa), findsOneWidget);
  });

  testWidgets('acesso terminado: pede para entrar de novo', (t) async {
    m.transporte.responder = (_) => _json(401, {});
    await m.montar(t);
    await m.ler(t, _qrA);
    expect(find.text('Seu acesso terminou'), findsOneWidget);
  });

  testWidgets('T-QR-13: retentar da sessão anterior não reenvia a etiqueta', (
    t,
  ) async {
    m.transporte.responder = _semRede;
    await m.montar(t);
    await m.ler(t, _qrA);
    final retentar = t
        .widget<OutlinedButton>(
          find.byWidgetPredicate((w) => w is OutlinedButton),
        )
        .onPressed!;
    m.auth.trocar('pessoa-2');
    await t.pumpAndSettle();
    retentar();
    await t.pumpAndSettle();
    expect(m.transporte.codigos, [_qrA]);
    expect(find.text(_vazio), findsOneWidget);
    await m.ler(t, _qrB);
    expect(m.transporte.codigos, [_qrA, _qrB]);
  });

  testWidgets('troca de sessão: some a ficha e a resposta atrasada', (t) async {
    await m.montar(t);
    await m.ler(t, _qrA);
    expect(find.text(_placa), findsOneWidget);

    m.auth.trocar('pessoa-2');
    await t.pumpAndSettle();
    expect(find.text(_placa), findsNothing);
    expect(find.text(_vazio), findsOneWidget);

    final atrasada = Completer<ResponseBody>();
    m.transporte.responder = (_) => atrasada.future;
    // A mesma etiqueta, em outra sessão, é uma consulta nova.
    await m.ler(t, _qrA);
    expect(m.transporte.codigos, [_qrA, _qrA]);

    m.auth.trocar('pessoa-3');
    await t.pumpAndSettle();
    atrasada.complete(_json(200, _ok()));
    await t.pumpAndSettle();
    expect(find.text(_placa), findsNothing);
    expect(find.text(_vazio), findsOneWidget);
  });

  final semAcesso = <String, BootstrapSession>{
    'papel de escritório': _sessao(papel: 'manager'),
    'sem ler OS': _sessao(chaves: const {'mobile:tow:access'}),
    'sem acesso ao guincho': _sessao(chaves: const {'work_orders:read'}),
    'organização sem o módulo': _sessao(modulo: 'inventory'),
  };
  semAcesso.forEach((caso, sessao) {
    testWidgets('$caso: não vê nada e não consulta', (t) async {
      await m.montar(t, sessao: sessao);
      await m.ler(t, _qrA);
      expect(canReadFieldVehicleQr(sessao), isFalse);
      expect(find.byType(Text), findsNothing);
      expect(find.byType(Scaffold), findsNothing);
      expect(m.transporte.codigos, isEmpty);
    });
  });

  test('predicado: os dois papéis de campo leem; sem sessão, não', () {
    expect(canReadFieldVehicleQr(_sessao()), isTrue);
    expect(canReadFieldVehicleQr(_sessao(papel: 'technician')), isTrue);
    expect(canReadFieldVehicleQr(null), isFalse);
  });

  testWidgets('voltar chama quem abriu a tela', (t) async {
    var voltou = 0;
    await m.montar(t, onVoltar: () => voltou++);
    await t.tap(find.byTooltip('Voltar'));
    expect(voltou, 1);
  });

  // Encaixe em 390×812 nos três temas; com ERP_CAPTURAS_DIR, grava o PNG.
  temasCampo.forEach((tema, criar) {
    testWidgets('T-QR-13: ficha e recusa a 200% no tema $tema', (t) async {
      t.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
      await m.montar(t, tema: criar());
      await m.ler(t, _qrA);
      expect(t.takeException(), isNull);
      expect(find.text(_placa), findsOneWidget);
      expect(
        t.getSize(find.byType(FilledButton)).height,
        greaterThanOrEqualTo(48),
      );
      m.transporte.responder = (_) => _json(404, {});
      await m.ler(t, _qrB);
      expect(t.takeException(), isNull);
      expect(find.text(_recusa), findsOneWidget);
      expect(find.text(_placa), findsNothing);
    });

    testWidgets('tema $tema: ficha, recusa e sem internet cabem', (t) async {
      if (capturasDir != null) {
        await t.runAsync(loadRoboto);
        await t.runAsync(loadMaterialIcons);
      }
      final sufixo = tema.replaceAll(' ', '-');
      await m.montar(
        t,
        tema: capturasDir == null ? criar() : _comRotuloLegivel(criar()),
      );
      await m.ler(t, _qrA);
      expect(t.takeException(), isNull);
      await capturar(t, 'eacampo-2812-ficha-$sufixo', pixelRatio: 1);
      m.transporte.responder = (_) => _json(404, {});
      await m.ler(t, _qrB);
      expect(t.takeException(), isNull);
      await capturar(t, 'eacampo-2812-recusa-$sufixo', pixelRatio: 1);
      m.transporte.responder = _semRede;
      await m.ler(t, _qrC);
      expect(t.takeException(), isNull);
      await capturar(t, 'eacampo-2812-sem-internet-$sufixo', pixelRatio: 1);
    });
  });
}

// B-APP-AUTORIDADE-MAPA — o Início com o mapa pequeno e o local do pedido
// preenchido pela posição (D-DONO-2912, opção B). Sem rede e sem visão nativa.
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart' as geo;
import 'package:maplibre_gl/maplibre_gl.dart';

import 'package:erp_techsolutions_mobile/core/location/geolocator_device_location_provider.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_position_source.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_position_source_native.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_repository.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_position.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_session.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_auth_notifier.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_position_controller.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_home_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_location_card.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_map_native.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_map_style.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_request_removal_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/ps_componentes.dart';

import 'b_app_autoridade_b2_telas_support.dart' show Sessao, sessao;
import 'b_app_autoridade_mapa_support.dart';

Future<void> _abre(WidgetTester t, Mundo mundo, Widget tela) async {
  t.view.physicalSize = const Size(390, 1400);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.reset);
  await t.pumpWidget(mundo.app(tela));
  await t.pumpAndSettle();
}

Widget _inicio() => AuthorityHomeScreen(session: sessao('a'));

const _local = Key('authority-location');

String _escrito(WidgetTester t) =>
    t.widget<TextField>(find.byKey(_local)).controller!.text;

Future<void> _digita(WidgetTester t, String texto) =>
    t.enterText(find.byKey(_local), texto);

ProviderContainer _container(WidgetTester t, Type tela) =>
    ProviderScope.containerOf(t.element(find.byType(tela)));

Future<void> _le(WidgetTester t, Type tela) async {
  await _container(t, tela).read(authorityPositionProvider.notifier).refresh();
  await t.pumpAndSettle();
}

Future<void> _envia(WidgetTester t) async {
  final botao = find.widgetWithText(PsPrimaryButton, 'Pedir remoção');
  await t.ensureVisible(botao);
  await t.tap(botao);
  await t.pumpAndSettle();
}

class _Sensor extends NativeGeolocatorLocationPort {
  final permission = Completer<geo.LocationPermission>();
  int checks = 0;
  int reads = 0;
  int streams = 0;

  @override
  Future<bool> isLocationServiceEnabled() async {
    checks++;
    return true;
  }

  @override
  Future<geo.LocationPermission> checkPermission() => permission.future;

  @override
  Future<geo.Position> getCurrentPosition({
    geo.LocationSettings? locationSettings,
  }) async {
    reads++;
    return geo.Position(
      latitude: -23,
      longitude: -46,
      timestamp: DateTime.utc(2026, 12, 28),
      accuracy: 10,
      altitude: 0,
      altitudeAccuracy: 0,
      heading: 0,
      headingAccuracy: 0,
      speed: 0,
      speedAccuracy: 0,
    );
  }

  @override
  Stream<geo.Position> positionUpdates(geo.LocationSettings settings) {
    streams++;
    return const Stream.empty();
  }
}

void main() {
  test(
    'fonte nativa exige aceite vigente antes de ler ou acompanhar o GPS',
    () async {
      final sensor = _Sensor();
      final owner = sessao('a');
      AuthoritySession? current = AuthoritySession(
        token: owner.token,
        authorityName: owner.authorityName,
        credentialKey: owner.credentialKey,
        locationNoticeRequired: true,
        capabilities: owner.capabilities,
      );
      final source = DeviceAuthorityPositionSource(sensor, () => current);

      expect((await source.read(ask: true)).fix, isNull);
      expect(await source.updates().toList(), isEmpty);
      expect(sensor.checks, 0);
      expect(sensor.streams, 0);

      current = owner;
      final interrupted = source.read(ask: false);
      current = sessao('b');
      sensor.permission.complete(geo.LocationPermission.whileInUse);
      expect((await interrupted).fix, isNull);
      expect(sensor.reads, 0);

      expect((await source.read(ask: false)).fix?.latitude, -23);
      expect(sensor.reads, 1);
    },
  );

  test('fonte nativa verifica a permissão ao abrir o fluxo de GPS', () async {
    final session = sessao('a');
    final denied = _Sensor();
    denied.permission.complete(geo.LocationPermission.denied);
    final deniedSource = DeviceAuthorityPositionSource(denied, () => session);

    expect(await deniedSource.updates().toList(), isEmpty);
    expect(denied.streams, 0, reason: 'GPS não abre sem permissão nativa');

    final allowed = _Sensor();
    allowed.permission.complete(geo.LocationPermission.whileInUse);
    final allowedSource = DeviceAuthorityPositionSource(allowed, () => session);

    await allowedSource.updates().drain<void>();
    expect(allowed.streams, 1);
  });

  group('Início', () {
    testWidgets('cartão com mapa, "Você está aqui", endereço e pedir aqui', (
      t,
    ) async {
      final mundo = Mundo();
      await _abre(t, mundo, _inicio());

      expect(find.text('Você está aqui'), findsOneWidget);
      expect(find.text(endereco), findsOneWidget);
      expect(find.text('Pedir remoção aqui'), findsOneWidget);
      expect(
        find.widgetWithIcon(IconButton, Icons.my_location),
        findsOneWidget,
      );
      expect(find.text(kAuthorityMapAttribution), findsOneWidget);
      expect(mundo.mapa.ultimo!.showPosition, isTrue);
      expect(mundo.mapa.ultimo!.center.accuracy, 18);
      expect(mundo.mapa.ultimo!.theme, AuthorityMapTheme.light);
      expect(mundo.servidor.consultas, [
        (token: 'jwe-a', lat: aqui.latitude, lon: aqui.longitude),
      ]);
      // A barra segue igual e não há ícone nem tela de mapa.
      expect(
        t
            .widgetList<NavigationDestination>(
              find.byType(NavigationDestination),
            )
            .map((d) => d.label),
        ['Início', 'Pedir remoção', 'Perfil'],
      );
      expect(find.byIcon(Icons.map), findsNothing);
      expect(find.byIcon(Icons.map_outlined), findsNothing);
    });

    testWidgets('T-06 atribuição do mapa cabe com letra ampliada', (t) async {
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      final mundo = Mundo();
      final atribuicao = find.text(kAuthorityMapAttribution);
      final botao = find.widgetWithIcon(IconButton, Icons.my_location);

      for (final tamanho in [const Size(360, 640), const Size(390, 812)]) {
        t.view.physicalSize = tamanho;
        for (final escala in [1.0, 1.3, 2.0]) {
          await t.pumpWidget(
            mundo.app(
              Scaffold(
                body: Builder(
                  builder: (context) => MediaQuery(
                    data: MediaQuery.of(
                      context,
                    ).copyWith(textScaler: TextScaler.linear(escala)),
                    child: const AuthorityLocationCard(),
                  ),
                ),
              ),
            ),
          );
          await t.pumpAndSettle();

          final paragrafo = t.renderObject<RenderParagraph>(atribuicao);
          // A seleção de uma linha inteira inclui o espaço que a precede na quebra.
          // Conferir apenas os glifos visíveis distingue esse espaço de texto cortado.
          final textoVisivel = RegExp(
            r'\S+',
          ).allMatches(kAuthorityMapAttribution);
          final caixas = [
            for (final palavra in textoVisivel)
              ...paragrafo.getBoxesForSelection(
                TextSelection(
                  baseOffset: palavra.start,
                  extentOffset: palavra.end,
                ),
              ),
          ];
          expect(caixas, isNotEmpty);
          expect(paragrafo.textScaler.scale(12), closeTo(12 * escala, 0.01));
          expect(
            caixas.map((caixa) => caixa.right),
            everyElement(lessThanOrEqualTo(paragrafo.size.width + 0.1)),
            reason: 'A atribuição deve quebrar linha em $tamanho a $escala.',
          );
          expect(t.getRect(atribuicao).overlaps(t.getRect(botao)), isFalse);
          expect(t.takeException(), isNull);
        }
      }
    });

    testWidgets('tema escuro e alto contraste usam o mapa escuro', (t) async {
      for (final (tema, esperado) in [
        (ErpMobileTheme.dark(), AuthorityMapTheme.dark),
        (ErpMobileTheme.highContrast(), AuthorityMapTheme.highContrast),
      ]) {
        final mundo = Mundo(tema: tema);
        await _abre(t, mundo, _inicio());
        expect(mundo.mapa.ultimo!.theme, esperado);
        await t.pumpWidget(const SizedBox());
      }
    });

    testWidgets('recentrar lê de novo e sobe o pedido de centralizar', (
      t,
    ) async {
      final mundo = Mundo();
      await _abre(t, mundo, _inicio());
      final antes = mundo.mapa.ultimo!.recenter;

      await t.tap(find.widgetWithIcon(IconButton, Icons.my_location));
      await t.pumpAndSettle();

      expect(mundo.mapa.ultimo!.recenter, antes + 1);
      expect(mundo.gps.leituras, [false, true]);
      // Mesmo lugar: o endereço não é consultado de novo.
      expect(mundo.servidor.consultas, hasLength(1));
    });

    testWidgets('andou mais que o trecho: endereço novo', (t) async {
      final mundo = Mundo();
      await _abre(t, mundo, _inicio());
      mundo.gps.leitura = const AuthorityPositionReading.at(
        AuthorityFix(latitude: -23.552, longitude: -46.6333, accuracy: 10),
      );
      mundo.servidor.resposta = 'Rua do Cais, 10, Santos';

      await _le(t, AuthorityHomeScreen);

      expect(find.text('Rua do Cais, 10, Santos'), findsOneWidget);
      expect(find.text(endereco), findsNothing);
      expect(mundo.servidor.consultas, hasLength(2));
    });

    testWidgets('sem endereço: "Posição do celular encontrada"', (t) async {
      final mundo = Mundo();
      mundo.servidor.resposta = null;
      await _abre(t, mundo, _inicio());

      expect(find.text('Posição do celular encontrada'), findsOneWidget);
      expect(find.text('Pedir remoção aqui'), findsOneWidget);
    });

    testWidgets('sem internet: ponto do GPS, sem consulta, sem "aqui"', (
      t,
    ) async {
      final mundo = Mundo(offline: true);
      await _abre(t, mundo, _inicio());

      expect(
        find.text('Sem internet · seu ponto continua certo'),
        findsOneWidget,
      );
      expect(find.text('Sem conexão'), findsOneWidget);
      expect(mundo.mapa.ultimo!.showPosition, isTrue);
      expect(mundo.servidor.consultas, isEmpty);
      expect(find.text('Pedir remoção aqui'), findsNothing);
      expect(
        find.widgetWithText(PsPrimaryButton, 'Pedir remoção'),
        findsOneWidget,
      );

      // Voltou a internet: o endereço aparece sozinho.
      (_container(t, AuthorityHomeScreen).read(networkStatusProvider.notifier)
              as Rede)
          .mudar(NetworkStatus.online);
      await t.pumpAndSettle();
      expect(find.text(endereco), findsOneWidget);
    });

    testWidgets('mantém o centro offline quando o GPS muda e recentra online', (
      t,
    ) async {
      final mundo = Mundo();
      await _abre(t, mundo, _inicio());
      final center = mundo.mapa.ultimo!.center;
      mundo.mapa.ultimo!.onAreaLoaded(center);
      addTearDown(mundo.gps.posicoes.close);

      // A próxima área foi pedida, mas ainda não terminou de carregar.
      const emCarga = AuthorityFix(
        latitude: -23.57,
        longitude: -46.65,
        accuracy: 12,
      );
      mundo.gps.leitura = const AuthorityPositionReading.at(emCarga);
      await _le(t, AuthorityHomeScreen);
      expect(mundo.mapa.ultimo!.center, emCarga);

      final rede =
          _container(
                t,
                AuthorityHomeScreen,
              ).read(networkStatusProvider.notifier)
              as Rede;
      rede.mudar(NetworkStatus.offline);
      await t.pumpAndSettle();

      const outroLocal = AuthorityFix(
        latitude: -23.96,
        longitude: -46.33,
        accuracy: 9,
      );
      expect(mundo.gps.posicoes.hasListener, isTrue);
      mundo.gps.posicoes.add(outroLocal);
      await t.pumpAndSettle();
      expect(mundo.mapa.ultimo!.center.latitude, center.latitude);
      expect(mundo.mapa.ultimo!.center.longitude, center.longitude);
      expect(mundo.mapa.ultimo!.position, outroLocal);
      expect(mundo.mapa.ultimo!.showPosition, isTrue);
      expect(mundo.servidor.consultas, hasLength(2));

      mundo.gps.leitura = const AuthorityPositionReading.at(outroLocal);
      await t.tap(find.widgetWithIcon(IconButton, Icons.my_location));
      await t.pumpAndSettle();
      expect(mundo.mapa.ultimo!.recenter, 0);
      expect(mundo.mapa.ultimo!.center.latitude, center.latitude);

      rede.mudar(NetworkStatus.online);
      await t.pumpAndSettle();
      expect(mundo.mapa.ultimo!.center, outroLocal);
      expect(mundo.gps.posicoes.hasListener, isFalse);
    });

    testWidgets('localização desligada: botão abre o ajuste do aparelho', (
      t,
    ) async {
      final gps = Gps(
        const AuthorityPositionReading.no(AuthorityPositionProblem.serviceOff),
      );
      final mundo = Mundo(gps: gps);
      await _abre(t, mundo, _inicio());

      expect(find.text('Localização desligada'), findsOneWidget);
      expect(mundo.mapa.ultimo, isNull);
      expect(mundo.servidor.consultas, isEmpty);
      expect(
        find.widgetWithText(PsPrimaryButton, 'Pedir remoção'),
        findsOneWidget,
      );
      await t.tap(find.text('Ligar a localização'));
      await t.pumpAndSettle();
      expect(gps.ajustes, [false]);
    });

    testWidgets('permissão negada pede de novo; bloqueada abre o app', (
      t,
    ) async {
      final gps = Gps(
        const AuthorityPositionReading.no(AuthorityPositionProblem.denied),
      );
      await _abre(t, Mundo(gps: gps), _inicio());
      expect(find.text('Localização não permitida'), findsOneWidget);
      await t.tap(find.text('Ligar a localização'));
      await t.pumpAndSettle();
      expect(gps.leituras, [false, true]);
      expect(gps.ajustes, isEmpty);

      gps.leitura = const AuthorityPositionReading.no(
        AuthorityPositionProblem.deniedForever,
      );
      await _le(t, AuthorityHomeScreen);
      await t.tap(find.text('Ligar a localização'));
      await t.pumpAndSettle();
      expect(gps.ajustes, [true]);
    });

    testWidgets('mapa que não carrega: diz isso e o pedido segue', (t) async {
      final mundo = Mundo();
      await _abre(t, mundo, _inicio());

      mundo.mapa.ultimo!.onFailed();
      await t.pumpAndSettle();

      expect(
        find.text('Mapa indisponível · tente centralizar de novo'),
        findsOneWidget,
      );
      expect(find.text(endereco), findsOneWidget);
      expect(find.text('Pedir remoção aqui'), findsOneWidget);
    });

    testWidgets('queda de rede cancela animação ainda sem evento de câmera', (
      t,
    ) async {
      late MapLibreMap map;
      final mundo = Mundo(
        mapBuilder: (spec) => buildAuthorityMap(
          spec,
          platformView: (widget) {
            map = widget;
            return const SizedBox.expand();
          },
        ),
      );
      await _abre(t, mundo, _inicio());
      final camera = _CameraPendente(map.initialCameraPosition!);
      map.onMapCreated!(camera);
      map.onStyleLoadedCallback!();
      map.onMapIdle!();
      await t.pumpAndSettle();

      mundo.gps.leitura = const AuthorityPositionReading.at(
        AuthorityFix(latitude: -23.96, longitude: -46.33, accuracy: 9),
      );
      await _le(t, AuthorityHomeScreen);
      expect(camera.animacoes, hasLength(1));

      final rede =
          _container(
                t,
                AuthorityHomeScreen,
              ).read(networkStatusProvider.notifier)
              as Rede;
      rede.mudar(NetworkStatus.offline);
      await t.pumpAndSettle();
      expect(camera.animacoes.length, 0);
      expect(camera.reposicionamentos, hasLength(1));
    });

    testWidgets('estilo pronto sem renderização cai no estado de falha', (
      t,
    ) async {
      late MapLibreMap map;
      final mundo = Mundo(
        mapBuilder: (spec) => buildAuthorityMap(
          spec,
          platformView: (widget) {
            map = widget;
            return const SizedBox.expand();
          },
        ),
      );
      await _abre(t, mundo, _inicio());

      const falha = 'Mapa indisponível · tente centralizar de novo';
      map.onStyleLoadedCallback!();
      await t.pump(const Duration(seconds: 5));
      expect(find.text(falha), findsNothing);

      await t.pump(const Duration(seconds: 6));
      await t.pump();
      expect(find.text(falha), findsOneWidget);
      expect(find.text('Pedir remoção aqui'), findsOneWidget);

      await t.tap(find.widgetWithIcon(IconButton, Icons.my_location));
      await t.pumpAndSettle();
      map.onStyleLoadedCallback!();
      map.onMapIdle!();
      await t.pump(const Duration(seconds: 11));
      expect(find.text(falha), findsNothing);
    });

    testWidgets('aviso de localização pendente: nada é lido nem enviado', (
      t,
    ) async {
      final mundo = Mundo(aviso: true);
      await _abre(t, mundo, _inicio());

      expect(find.text('Aviso de localização'), findsOneWidget);
      expect(mundo.gps.leituras, isEmpty);
      expect(mundo.servidor.consultas, isEmpty);
      expect(mundo.mapa.ultimo, isNull);
      expect(mundo.gps.posicoes.hasListener, isFalse);
      expect(
        find.widgetWithText(PsPrimaryButton, 'Pedir remoção'),
        findsOneWidget,
      );

      final sessao =
          _container(
                t,
                AuthorityHomeScreen,
              ).read(authorityAuthStateProvider.notifier)
              as Sessao;
      sessao.trocar('a');
      await t.pumpAndSettle();
      expect(mundo.mapa.ultimo!.center, aqui);
      expect(mundo.gps.leituras, isNotEmpty);
    });

    testWidgets('na web não há mapa nem leitura de posição', (t) async {
      final mundo = Mundo(fila: false);
      await _abre(t, mundo, _inicio());

      expect(find.text('Você está aqui'), findsNothing);
      expect(mundo.mapa.ultimo, isNull);
      expect(mundo.gps.leituras, isEmpty);
      expect(
        find.widgetWithText(PsPrimaryButton, 'Pedir remoção'),
        findsOneWidget,
      );
    });
  });

  group('Pedir remoção', () {
    testWidgets('o local vem preenchido e vai no pedido', (t) async {
      final mundo = Mundo();
      await _abre(t, mundo, const AuthorityRequestRemovalScreen());

      expect(_escrito(t), endereco);
      expect(
        find.text('Local do celular · toque para corrigir'),
        findsOneWidget,
      );
      await _envia(t);
      expect(mundo.servidor.recibos.single['location'], endereco);
    });

    testWidgets('sem endereço, vai a posição em texto legível', (t) async {
      final mundo = Mundo();
      mundo.servidor.resposta = null;
      await _abre(t, mundo, const AuthorityRequestRemovalScreen());
      expect(
        find.text('Local do celular · toque para corrigir'),
        findsOneWidget,
      );

      expect(
        _escrito(t),
        'Posição do celular: -23.550500, -46.633300 (margem de 18 m)',
      );
    });

    testWidgets('o que a pessoa escreveu nunca é trocado', (t) async {
      final mundo = Mundo();
      await _abre(t, mundo, const AuthorityRequestRemovalScreen());
      await _digita(t, 'Portão 3 do terminal');
      mundo.gps.leitura = const AuthorityPositionReading.at(
        AuthorityFix(latitude: -23.56, longitude: -46.64, accuracy: 5),
      );
      mundo.servidor.resposta = 'Outra rua, 1';

      await _le(t, AuthorityRequestRemovalScreen);

      expect(_escrito(t), 'Portão 3 do terminal');
      expect(
        find.textContaining('Local do celular · toque para corrigir'),
        findsNothing,
      );
    });

    testWidgets('campo apagado fica vazio e não impede o envio', (t) async {
      final mundo = Mundo();
      await _abre(t, mundo, const AuthorityRequestRemovalScreen());
      await _digita(t, '');
      await t.pumpAndSettle();
      await _le(t, AuthorityRequestRemovalScreen);

      expect(_escrito(t), isEmpty);
      await _envia(t);
      expect(mundo.servidor.recibos.single.containsKey('location'), isFalse);
    });

    testWidgets('sem posição o campo fica vazio e o pedido sai', (t) async {
      final mundo = Mundo(
        gps: Gps(
          const AuthorityPositionReading.no(AuthorityPositionProblem.denied),
        ),
      );
      await _abre(t, mundo, const AuthorityRequestRemovalScreen());

      expect(_escrito(t), isEmpty);
      await _envia(t);
      expect(mundo.servidor.recibos, hasLength(1));
    });

    testWidgets('"Pedir outra" preenche de novo pela posição', (t) async {
      final mundo = Mundo();
      await _abre(t, mundo, const AuthorityRequestRemovalScreen());
      await _digita(t, 'Portão 3');
      await _envia(t);

      final outra = find.textContaining('Pedir outra');
      await t.ensureVisible(outra);
      await t.tap(outra);
      await t.pumpAndSettle();

      expect(_escrito(t), endereco);
    });

    testWidgets('na web o pedido não lê a posição', (t) async {
      final mundo = Mundo(fila: false);
      await _abre(t, mundo, const AuthorityRequestRemovalScreen());

      expect(mundo.gps.leituras, isEmpty);
      expect(_escrito(t), isEmpty);
    });
  });

  group('endereço no servidor', () {
    AuthorityRepository repo(
      ResponseBody Function(RequestOptions) responde,
      List<RequestOptions> vistos,
    ) {
      final dio = Dio()
        ..httpClientAdapter = _Adaptador((o) {
          vistos.add(o);
          return responde(o);
        });
      return AuthorityRepository(erpDio: Dio(), portalDio: dio);
    }

    ResponseBody json(Object corpo, [int status = 200]) =>
        ResponseBody.fromString(
          jsonEncode(corpo),
          status,
          headers: {
            Headers.contentTypeHeader: ['application/json'],
          },
        );

    test('posta a posição na rota da autoridade, com a sessão', () async {
      final vistos = <RequestOptions>[];
      final r = repo(
        (_) => json({
          'data': {'address': ' Rua A, 1 '},
        }),
        vistos,
      );

      expect(await r.addressFor('jwe', -1.5, 2.5), 'Rua A, 1');
      expect(vistos.single.method, 'POST');
      expect(
        vistos.single.path,
        '/portal/v1/authority-mobile/location/address',
      );
      expect(vistos.single.data, {'latitude': -1.5, 'longitude': 2.5});
      expect(vistos.single.headers.values, contains('jwe'));
    });

    test('sem endereço, erro ou corpo estranho: null, sem estourar', () async {
      for (final resposta in [
        json({
          'data': {'address': null, 'reason': 'disabled'},
        }),
        json({'data': <String, Object>{}}),
        json([1]),
        json({'error': 'x'}, 500),
      ]) {
        expect(await repo((_) => resposta, []).addressFor('j', 0, 0), isNull);
      }
    });
  });

  test('o estilo do mapa usa a fonte aberta da web, sem chave', () {
    for (final tema in AuthorityMapTheme.values) {
      final estilo =
          jsonDecode(authorityMapStyle(tema)) as Map<String, Object?>;
      expect(
        estilo.keys,
        unorderedEquals(['version', 'name', 'glyphs', 'sources', 'layers']),
      );
      expect(estilo['sources'], {
        'openmaptiles': {
          'type': 'vector',
          'url': 'https://tiles.openfreemap.org/planet',
        },
      });
      expect(
        estilo['glyphs'],
        'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
      );
      expect(
        (estilo['layers'] as List).first,
        containsPair('id', 'background'),
      );
      expect(estilo['layers'], hasLength(13));
    }
  });
}

class _CameraPendente implements MapLibreMapController {
  _CameraPendente(this.cameraPosition);

  @override
  final CameraPosition cameraPosition;
  final animacoes = <CameraUpdate>[];
  final reposicionamentos = <CameraUpdate>[];

  @override
  Future<bool?> animateCamera(CameraUpdate update, {Duration? duration}) async {
    animacoes.add(update);
    return true;
  }

  @override
  Future<bool?> moveCamera(CameraUpdate update) async {
    reposicionamentos.add(update);
    animacoes.clear();
    return true;
  }

  @override
  Future<void> clearFills() async {}

  @override
  Future<void> clearCircles() async {}

  @override
  Future<Fill> addFill(
    FillOptions options, [
    Map<String, dynamic>? data,
  ]) async => Fill('fill', options, data);

  @override
  Future<Circle> addCircle(
    CircleOptions options, [
    Map<String, dynamic>? data,
  ]) async => Circle('circle', options, data);

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Adaptador implements HttpClientAdapter {
  _Adaptador(this.responde);

  final ResponseBody Function(RequestOptions) responde;

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async => responde(options);

  @override
  void close({bool force = false}) {}
}

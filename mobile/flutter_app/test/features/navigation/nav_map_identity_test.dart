import 'package:erp_techsolutions_mobile/features/navigation/data/nav_map_identity.dart';
import 'package:erp_techsolutions_mobile/features/navigation/domain/nav_contract.dart';
import 'package:erp_techsolutions_mobile/features/navigation/ui/nav_map.dart';
import 'package:erp_techsolutions_mobile/features/navigation/ui/nav_map_native.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:maplibre_gl/maplibre_gl.dart';

import 'nav_test_doubles.dart';

const _aws = 'https://maps.geo.sa-east-1.amazonaws.com/v2/styles/x/descriptor';
final _certificate = List.filled(20, 'AB').join(':');

/// A regra do MapLibre: lista vazia alcança todo endereço.
Map<String, String> _sent(
  String url,
  Map<String, String> headers,
  List<String> addresses,
) => addresses.isEmpty || addresses.any((item) => RegExp(item).hasMatch(url))
    ? headers
    : const {};

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const channel = MethodChannel('erp_techsolutions/app_identity');
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  tearDown(() => messenger.setMockMethodCallHandler(channel, null));

  Widget map(
    String style, {
    required NavMapIdentity identity,
    required NavMapHeaders headers,
    required void Function(MapLibreMap) onMap,
    VoidCallback? onFailed,
  }) => MaterialApp(
    home: buildNavMap(
      NavMapSpec(
        style: style,
        route: route,
        position: const NavPoint(-23, -46),
        heading: 0,
        recenter: 0,
        onFailed: onFailed ?? () {},
      ),
      cacheLimit: (_) async {},
      identity: identity,
      headers: headers,
      platformView: (map) {
        onMap(map);
        return const SizedBox();
      },
    ),
  );

  testWidgets('T-35 a identificação vai só ao mapa da AWS, antes do estilo', (
    tester,
  ) async {
    late MapLibreMap current;
    Map<String, String>? headers;
    List<String>? addresses;
    final styles = <String>[];
    List<String>? before;
    await tester.pumpWidget(
      map(
        _aws,
        identity: () async => {'X-Android-Package': 'app.teste'},
        headers: (value, filter) async {
          before = [...styles];
          headers = value;
          addresses = filter;
        },
        onMap: (map) {
          current = map;
          styles.add(map.styleString);
        },
      ),
    );
    await tester.pump();
    expect(current.styleString, navMapBlankStyle);
    current.onStyleLoadedCallback!();
    await tester.pump();
    await tester.pump();
    expect(current.styleString, _aws);
    expect(before, everyElement(navMapBlankStyle));

    for (final url in [
      _aws,
      'https://maps.geo.us-east-1.amazonaws.com/v2/tiles/t/1/2/3',
    ]) {
      expect(_sent(url, headers!, addresses!), headers, reason: url);
    }
    for (final url in [
      'https://tiles.openfreemap.org/styles/liberty',
      'https://routes.geo.sa-east-1.amazonaws.com/v2/routes',
      'https://maps.geo.sa-east-1.amazonaws.com.exemplo.test/v2/tiles',
      'https://exemplo.test/?u=https://maps.geo.sa-east-1.amazonaws.com/v2',
      'http://maps.geo.sa-east-1.amazonaws.com/v2/tiles',
      'https://usuario@maps.geo.sa-east-1.amazonaws.com/v2/tiles',
    ]) {
      expect(_sent(url, headers!, addresses!), isEmpty, reason: url);
    }
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('T-36 servidor aberto não lê nem recebe a identificação', (
    tester,
  ) async {
    late MapLibreMap current;
    await tester.pumpWidget(
      map(
        'https://tiles.example/style',
        identity: () async => fail('não deve ler a identificação'),
        headers: (_, _) async => fail('não deve mandar cabeçalho'),
        onMap: (map) => current = map,
      ),
    );
    await tester.pump();
    expect(current.styleString, 'https://tiles.example/style');
    current.onStyleLoadedCallback!();
    await tester.pump();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('T-37 leitura falha: mapa indisponível e nenhum pedido à AWS', (
    tester,
  ) async {
    late MapLibreMap current;
    var failed = false;
    await tester.pumpWidget(
      map(
        _aws,
        identity: readNavMapIdentity,
        headers: (_, _) async => fail('não deve mandar cabeçalho'),
        onMap: (map) => current = map,
        onFailed: () => failed = true,
      ),
    );
    await tester.pump();
    messenger.setMockMethodCallHandler(
      channel,
      (_) async => throw PlatformException(code: 'identity_unavailable'),
    );
    current.onStyleLoadedCallback!();
    await tester.pump();
    await tester.pump();
    expect(failed, isTrue);
    expect(current.styleString, navMapBlankStyle);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('T-38 estilo vazio ocioso não conta como mapa carregado', (
    tester,
  ) async {
    late MapLibreMap current;
    var failed = false;
    await tester.pumpWidget(
      map(
        _aws,
        identity: () async => const {},
        headers: (_, _) async {},
        onMap: (map) => current = map,
        onFailed: () => failed = true,
      ),
    );
    await tester.pump();
    current.onMapIdle!();
    await tester.pump(const Duration(seconds: 16));
    expect(failed, isTrue);
    await tester.pumpWidget(const SizedBox());
  });

  test('T-39 só aceita pacote e assinatura no formato da AWS', () async {
    void answer(Map<String, String> value) =>
        messenger.setMockMethodCallHandler(channel, (_) async => value);
    answer({'package': 'app.teste', 'certificate': _certificate});
    expect(await readNavMapIdentity(), {
      'X-Android-Package': 'app.teste',
      'X-Android-Cert': _certificate,
    });
    for (final value in [
      {'package': '', 'certificate': _certificate},
      {'package': 'app.teste', 'certificate': _certificate.replaceAll(':', '')},
      {'package': 'app.teste', 'certificate': _certificate.toLowerCase()},
    ]) {
      answer(value);
      await expectLater(readNavMapIdentity(), throwsStateError);
    }
  });
}

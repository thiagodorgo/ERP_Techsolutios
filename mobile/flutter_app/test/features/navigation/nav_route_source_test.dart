import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_codec.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/features/navigation/data/nav_route_source.dart';
import 'package:erp_techsolutions_mobile/features/navigation/domain/nav_contract.dart';
import 'package:erp_techsolutions_mobile/features/navigation/domain/nav_settings.dart';
import 'package:flutter_test/flutter_test.dart';

import 'nav_test_doubles.dart';

Map<String, Object?> payload() => {
  'data': {
    'route_id': 'route-test',
    'distance_meters': 1000,
    'duration_seconds': 300,
    'geometry': [
      [-46, -23],
      [-46.01, -23.01],
    ],
    'steps': [
      {
        'index': 0,
        'type': 'turn',
        'modifier': 'right',
        'road_name': 'Rua',
        'exit_number': null,
        'distance_meters': 100,
        'duration_seconds': 20,
        'geometry_offset': 0,
      },
    ],
    'attribution': 'Fornecedor',
  },
};

void main() {
  test(
    'T-12 rede manda apenas perna, posição e motivo; destino é do servidor',
    () async {
      final dio = Dio();
      late RequestOptions sent;
      dio.interceptors.add(
        InterceptorsWrapper(
          onRequest: (options, handler) {
            sent = options;
            handler.resolve(Response(requestOptions: options, data: payload()));
          },
        ),
      );
      final result = await HttpNavRouteSource(dio).fetch(
        workOrderId: 'work-test',
        leg: NavLeg.dropoff,
        from: fix(),
        reason: NavRouteReason.offRoute,
      );
      expect(
        sent.path,
        '/api/v1/mobile/work-orders/work-test/navigation-route',
      );
      expect(sent.data, {
        'leg': 'dropoff',
        'position': {'latitude': -23.0, 'longitude': -46.0},
        'reason': 'off_route',
      });
      expect(result.geometry.first.latitude, -23);
      expect(result.geometry.first.longitude, -46);
      expect(result.steps.single.modifier, 'right');
      expect(result.attribution, 'Fornecedor');
      dio.close();
    },
  );

  for (final entry in {
    403: NavFailure.forbidden,
    404: NavFailure.forbidden,
    409: NavFailure.disabled,
    429: NavFailure.limit,
    503: NavFailure.unavailable,
  }.entries) {
    test('T-13 HTTP ${entry.key} vira erro seguro', () async {
      final dio = Dio();
      dio.interceptors.add(
        InterceptorsWrapper(
          onRequest: (options, handler) {
            handler.reject(
              DioException(
                requestOptions: options,
                response: Response(
                  requestOptions: options,
                  statusCode: entry.key,
                  data: 'private',
                ),
              ),
            );
          },
        ),
      );
      await expectLater(
        HttpNavRouteSource(dio).fetch(
          workOrderId: 'work-test',
          leg: NavLeg.pickup,
          from: fix(),
          reason: NavRouteReason.start,
        ),
        throwsA(
          isA<NavRouteFailure>().having((e) => e.kind, 'kind', entry.value),
        ),
      );
      dio.close();
    });
  }

  test(
    'T-14 rota vazia, coordenada inválida, passo inválido e atribuição ausente são recusados',
    () {
      for (final change in <void Function(Map)>[
        (data) => data['geometry'] = [],
        (data) => data['geometry'] = [
          [181, -23],
          [-46, -23],
        ],
        (data) => data['geometry'] = [
          [double.nan, -23],
          [-46, -23],
        ],
        (data) => data['distance_meters'] = -1,
        (data) => data['attribution'] = '',
        (data) => ((data['steps'] as List).first as Map)['geometry_offset'] = 5,
        (data) => ((data['steps'] as List).first as Map)['type'] = 'unknown',
      ]) {
        final body = payload();
        change(body['data'] as Map);
        expect(() => parseNavRoute(body), throwsA(isA<NavRouteFailure>()));
      }
    },
  );

  test(
    'T-15 bootstrap é fechado por padrão e nunca troca AWS por mapa aberto',
    () {
      for (final value in [
        null,
        {},
        {'mode': 'other'},
        {'mode': 'aws'},
        {'mode': 'aws', 'map_style_url': 'http://invalid.example/style'},
        {'mode': 'aws', 'map_style_url': 'file:///map.json'},
      ]) {
        expect(NavSettings.fromJson(value).enabled, isFalse);
      }
      expect(
        NavSettings.fromJson({
          'mode': 'open',
          'map_style_url': 'https://ignored.example',
        }).mapStyleUrl,
        isNull,
      );
      final aws = NavSettings.fromJson({
        'mode': 'aws',
        'map_style_url': 'https://maps.example/style',
      });
      expect(aws.mode, NavMode.aws);
      expect(aws.mapStyleUrl, 'https://maps.example/style');
    },
  );

  test(
    'T-24 navigation do bootstrap é lida e preservada ao vincular sessão; cache não guarda estilo/chave',
    () {
      final parsed = bootstrapSessionFromJson({
        'user': {
          'sub': 'user-test',
          'email': 'test@example.invalid',
          'tenantId': 'org-test',
          'tenantRole': 'field_technician',
          'tenantRoles': ['field_technician'],
        },
        'navigation': {
          'mode': 'aws',
          'map_style_url': 'https://maps.example/style?key=map-test',
        },
      });
      expect(parsed.navigation.mode, NavMode.aws);
      expect(
        parsed.withOwnerKey('owner-test').navigation,
        same(parsed.navigation),
      );
      final cache = BootstrapSessionCodec.encode(parsed);
      expect(cache, isNot(contains('map-test')));
      expect(BootstrapSessionCodec.decode(cache).navigation.mode, NavMode.off);
    },
  );
}

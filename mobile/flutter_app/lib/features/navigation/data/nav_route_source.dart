import 'package:dio/dio.dart';

import '../domain/nav_contract.dart';

enum NavFailure { forbidden, disabled, limit, unavailable, invalid }

class NavRouteFailure implements Exception {
  const NavRouteFailure(this.kind);
  final NavFailure kind;
  @override
  String toString() => 'NavRouteFailure';
}

/// Usa o cliente autenticado do app; nunca grava rota nem posição.
class HttpNavRouteSource implements NavRouteSource {
  HttpNavRouteSource(this.dio);
  final Dio dio;

  @override
  Future<NavRoute> fetch({
    required String workOrderId,
    required NavLeg leg,
    required NavFix from,
    required NavRouteReason reason,
  }) async {
    try {
      final response = await dio.post<Object?>(
        '/api/v1/mobile/work-orders/${Uri.encodeComponent(workOrderId)}/navigation-route',
        data: {
          'leg': leg.name,
          'position': {
            'latitude': from.point.latitude,
            'longitude': from.point.longitude,
          },
          'reason': reason == NavRouteReason.start ? 'start' : 'off_route',
        },
        options: Options(
          sendTimeout: const Duration(seconds: 15),
          receiveTimeout: const Duration(seconds: 15),
        ),
      );
      return parseNavRoute(response.data);
    } on DioException catch (e) {
      throw NavRouteFailure(switch (e.response?.statusCode) {
        401 || 403 || 404 => NavFailure.forbidden,
        409 => NavFailure.disabled,
        429 => NavFailure.limit,
        _ => NavFailure.unavailable,
      });
    } on NavRouteFailure {
      rethrow;
    } catch (_) {
      throw const NavRouteFailure(NavFailure.invalid);
    }
  }
}

NavRoute parseNavRoute(Object? body) {
  const invalid = NavRouteFailure(NavFailure.invalid);
  if (body is! Map || body['data'] is! Map) throw invalid;
  final data = body['data'] as Map;
  double number(Object? v) {
    if (v is! num || !v.isFinite || v < 0) throw invalid;
    return v.toDouble();
  }

  final raw = data['geometry'];
  if (raw is! List || raw.length < 2 || raw.length > 100000) throw invalid;
  final geometry = raw
      .map((v) {
        if (v is! List || v.length != 2 || v[0] is! num || v[1] is! num) {
          throw invalid;
        }
        final lng = (v[0] as num).toDouble();
        final lat = (v[1] as num).toDouble();
        if (!lng.isFinite ||
            !lat.isFinite ||
            lng.abs() > 180 ||
            lat.abs() > 90) {
          throw invalid;
        }
        return NavPoint(lat, lng);
      })
      .toList(growable: false);
  final rawSteps = data['steps'];
  if (rawSteps is! List || rawSteps.isEmpty || rawSteps.length > 10000) {
    throw invalid;
  }
  const types = {
    'depart',
    'continue',
    'turn',
    'keep',
    'ramp',
    'enter_highway',
    'exit_highway',
    'roundabout_enter',
    'roundabout_exit',
    'u_turn',
    'arrive',
    'other',
  };
  const modifiers = {
    'left',
    'right',
    'slight_left',
    'slight_right',
    'sharp_left',
    'sharp_right',
    'straight',
  };
  var lastOffset = -1;
  final steps = rawSteps
      .map((s) {
        if (s is! Map ||
            s['index'] is! int ||
            s['geometry_offset'] is! int ||
            !types.contains(s['type']) ||
            (s['modifier'] != null && !modifiers.contains(s['modifier'])) ||
            (s['road_name'] != null && s['road_name'] is! String) ||
            (s['exit_number'] != null &&
                (s['exit_number'] is! int || (s['exit_number'] as int) < 1))) {
          throw invalid;
        }
        final offset = s['geometry_offset'] as int;
        if (offset < lastOffset || offset < 0 || offset >= geometry.length) {
          throw invalid;
        }
        lastOffset = offset;
        return NavStep(
          index: s['index'] as int,
          type: s['type'] as String,
          modifier: s['modifier'] as String?,
          roadName: s['road_name'] as String?,
          exitNumber: s['exit_number'] as int?,
          geometryOffset: offset,
          distanceMeters: number(s['distance_meters']),
          durationSeconds: number(s['duration_seconds']),
        );
      })
      .toList(growable: false);
  final id = data['route_id'];
  final attribution = data['attribution'];
  if (id is! String ||
      id.isEmpty ||
      attribution is! String ||
      attribution.trim().isEmpty) {
    throw invalid;
  }
  for (var i = 0; i < steps.length; i++) {
    if (steps[i].index != i) throw invalid;
  }
  return NavRoute(
    routeId: id,
    geometry: geometry,
    steps: steps,
    distanceMeters: number(data['distance_meters']),
    durationSeconds: number(data['duration_seconds']),
    attribution: attribution,
  );
}

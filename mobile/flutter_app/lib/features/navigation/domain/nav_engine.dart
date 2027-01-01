import 'dart:math' as math;

import 'nav_contract.dart';
import 'nav_phrases.dart';

/// Estado isolado por viagem. [NavFix.at] é a única fonte de tempo.
NavEngine createNavEngine() => _NavEngine();

class _NavEngine implements NavEngine {
  NavRoute? _route;
  List<double> _offsets = [];
  double _progress = 0;
  int _segment = 0;
  int _badReadings = 0;
  DateTime? _lastAt;
  NavPoint? _lastGoodPoint;
  NavState? _state;
  final Map<int, int> _announced = {};

  @override
  void load(NavRoute route) {
    if (route.geometry.length < 2 ||
        !route.geometry.every(_validPoint) ||
        !_nonnegative(route.distanceMeters) ||
        !_nonnegative(route.durationSeconds)) {
      throw ArgumentError('Rota inválida.');
    }
    final offsets = <double>[0];
    for (var i = 1; i < route.geometry.length; i++) {
      offsets.add(
        offsets.last + _distance(route.geometry[i - 1], route.geometry[i]),
      );
    }
    if (offsets.last < 1) throw ArgumentError('Rota sem extensão.');
    var previousOffset = -1;
    var previousIndex = -1;
    for (final step in route.steps) {
      if (step.geometryOffset < previousOffset ||
          step.geometryOffset >= route.geometry.length ||
          step.geometryOffset < 0 ||
          step.index <= previousIndex ||
          !_nonnegative(step.distanceMeters) ||
          !_nonnegative(step.durationSeconds)) {
        throw ArgumentError('Manobras inválidas.');
      }
      previousOffset = step.geometryOffset;
      previousIndex = step.index;
    }
    // Copiar listas impede que o chamador mude a geometria durante a viagem.
    _route = NavRoute(
      routeId: route.routeId,
      distanceMeters: route.distanceMeters,
      durationSeconds: route.durationSeconds,
      geometry: List.unmodifiable(route.geometry),
      steps: List.unmodifiable(route.steps),
      attribution: route.attribution,
    );
    _offsets = offsets;
    _progress = 0;
    _segment = 0;
    _badReadings = 0;
    _lastAt = null;
    _lastGoodPoint = null;
    _state = null;
    _announced.clear();
  }

  @override
  NavState update(NavFix fix) {
    final route = _route;
    if (route == null) throw StateError('Carregue uma rota antes de navegar.');
    final lastAt = _lastAt;
    // Replays e leituras atrasadas não contam como nova evidência nem nova fala.
    if (lastAt != null && !fix.at.isAfter(lastAt)) {
      return _snapshot(_state!.status);
    }
    final elapsed = lastAt == null
        ? 0.0
        : fix.at.difference(lastAt).inMilliseconds / 1000;
    _lastAt = fix.at;
    if (_state?.status == NavStatus.arrived) {
      return _snapshot(NavStatus.arrived);
    }
    if (!_validPoint(fix.point) ||
        !_nonnegative(fix.accuracyMeters) ||
        fix.accuracyMeters > 35 ||
        !_nonnegative(fix.speedMps) ||
        !fix.headingDegrees.isFinite ||
        elapsed > 15) {
      _badReadings = 0;
      _lastGoodPoint = null;
      return _publish(
        NavStatus.weakSignal,
        statusPhrase: 'Sinal de GPS fraco.',
      );
    }

    final speed = fix.speedMps.clamp(0.0, 55.0);
    final moved = _lastGoodPoint == null
        ? 0.0
        : _distance(_lastGoodPoint!, fix.point);
    final stationaryTolerance = math.max(10.0, fix.accuracyMeters * 2);
    final cumulativeMoved = _state == null
        ? 0.0
        : _distance(_state!.snapped, fix.point);
    final stationary =
        _lastGoodPoint != null &&
        speed < 1.0 &&
        moved <= stationaryTolerance &&
        cumulativeMoved <= stationaryTolerance;
    // Janela ao longo da linha, não uma busca global pelo segmento mais perto.
    // Após túnel/lacuna não há orçamento acumulado para saltar quarteirões.
    final motionBudget = stationary
        ? 0.0
        : lastAt == null
        ? 80.0
        : math.max(30.0, speed * elapsed * 1.5 + 15);
    // Uma velocidade/rumo espúrios sem deslocamento não autorizam cruzar para
    // a pista de retorno próxima. Tolerância cobre a incerteza entre leituras.
    final budget = _lastGoodPoint == null
        ? motionBudget
        : math.min(
            motionBudget,
            moved + math.max(10.0, fix.accuracyMeters * 2),
          );
    final match = _match(fix, budget);
    final tooFar = match.distance > math.max(25.0, fix.accuracyMeters * 2);
    final wrongWay = speed >= 2.5 && match.headingDifference > 70;
    if (tooFar || wrongWay) {
      _badReadings++;
      // Manter o encaixe anterior: GPS fora da rota não consome manobras.
      if (_badReadings >= 3) {
        return _publish(NavStatus.offRoute, statusPhrase: 'Você saiu da rota.');
      }
      return _publish(NavStatus.onRoute);
    }
    _badReadings = 0;
    _lastGoodPoint = fix.point;
    if (!stationary) {
      _progress = math.max(_progress, match.progress);
      _segment = match.segment;
    }
    if (_offsets.last - _progress <= 12 &&
        _distance(fix.point, route.geometry.last) <= 15) {
      _progress = _offsets.last;
      return _publish(
        NavStatus.arrived,
        statusPhrase: 'Você chegou ao destino.',
      );
    }

    final next = _nextStep();
    String? say;
    if (next != null) {
      final distance = math.max(0.0, _offsets[next.geometryOffset] - _progress);
      final thresholds = [
        math.max(300.0, speed * 20),
        math.max(100.0, speed * 8),
        math.max(15.0, speed * 2),
      ];
      final stage = distance <= thresholds[2] + 0.5
          ? 2
          : distance <= thresholds[1] + 0.5
          ? 1
          : distance <= thresholds[0] + 0.5
          ? 0
          : -1;
      // Estágio monotônico por manobra; mudar velocidade não rearma aviso.
      if (stage >= 0 && stage > (_announced[next.index] ?? -1)) {
        _announced[next.index] = stage;
        say = navInstruction(next, meters: stage == 2 ? 0 : distance);
      }
    }
    return _publish(NavStatus.onRoute, say: say);
  }

  _Match _match(NavFix fix, double budget) {
    final points = _route!.geometry;
    final end = math.min(_offsets.last, _progress + budget);
    _Match? best;
    var bestScore = double.infinity;
    for (var i = _segment; i < points.length - 1 && _offsets[i] <= end; i++) {
      final length = _offsets[i + 1] - _offsets[i];
      if (length < 0.01 || _offsets[i + 1] < _progress) continue;
      final a = points[i];
      final b = points[i + 1];
      final scale = math.cos(a.latitude * math.pi / 180);
      final dx = _longitudeDelta(b.longitude - a.longitude) * scale;
      final dy = b.latitude - a.latitude;
      final px = _longitudeDelta(fix.point.longitude - a.longitude) * scale;
      final py = fix.point.latitude - a.latitude;
      final low = ((_progress - _offsets[i]) / length).clamp(0.0, 1.0);
      final high = ((end - _offsets[i]) / length).clamp(low, 1.0);
      final t = ((px * dx + py * dy) / (dx * dx + dy * dy)).clamp(low, high);
      final progress = _offsets[i] + length * t;
      final point = _interpolate(a, b, t);
      final distance = _distance(fix.point, point);
      final heading = (math.atan2(dx, dy) * 180 / math.pi + 360) % 360;
      final difference = _longitudeDelta(fix.headingDegrees - heading).abs();
      // Em cruzamentos/trechos próximos, priorizar continuidade e orientação.
      final score =
          distance +
          (progress - _progress) * 0.15 +
          (fix.speedMps >= 2.5 ? difference / 3 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = _Match(i, progress, distance, difference);
      }
    }
    return best ?? _Match(_segment, _progress, double.infinity, 0);
  }

  NavStep? _nextStep() {
    for (final step in _route!.steps) {
      if (step.type == 'depart') continue;
      if (_offsets[step.geometryOffset] + 0.5 >= _progress) return step;
    }
    return null;
  }

  NavState _publish(NavStatus status, {String? say, String? statusPhrase}) {
    if (statusPhrase != null && _state?.status != status) say = statusPhrase;
    final result = _snapshot(status, say: say);
    _state = result;
    return result;
  }

  NavState _snapshot(NavStatus status, {String? say}) {
    final route = _route!;
    final remainingFraction = (1 - _progress / _offsets.last).clamp(0.0, 1.0);
    final next = status == NavStatus.arrived ? null : _nextStep();
    var segment = _segment;
    while (segment < _offsets.length - 2 &&
        _offsets[segment + 1] <= _progress) {
      segment++;
    }
    final length = _offsets[segment + 1] - _offsets[segment];
    final t = length == 0
        ? 1.0
        : ((_progress - _offsets[segment]) / length).clamp(0.0, 1.0);
    return NavState(
      status: status,
      snapped: _interpolate(
        route.geometry[segment],
        route.geometry[segment + 1],
        t,
      ),
      remainingMeters: route.distanceMeters * remainingFraction,
      remainingSeconds: route.durationSeconds * remainingFraction,
      metersToNextStep: next == null
          ? 0
          : math.max(0.0, _offsets[next.geometryOffset] - _progress),
      nextStep: next,
      say: say,
    );
  }
}

class _Match {
  const _Match(
    this.segment,
    this.progress,
    this.distance,
    this.headingDifference,
  );
  final int segment;
  final double progress;
  final double distance;
  final double headingDifference;
}

bool _nonnegative(double value) => value.isFinite && value >= 0;
bool _validPoint(NavPoint p) =>
    p.latitude.isFinite &&
    p.longitude.isFinite &&
    p.latitude.abs() <= 90 &&
    p.longitude.abs() <= 180;
double _longitudeDelta(double value) => (value + 180) % 360 - 180;

NavPoint _interpolate(NavPoint a, NavPoint b, double t) => NavPoint(
  a.latitude + (b.latitude - a.latitude) * t,
  _longitudeDelta(a.longitude + _longitudeDelta(b.longitude - a.longitude) * t),
);

double _distance(NavPoint a, NavPoint b) {
  const radians = math.pi / 180;
  final lat = (b.latitude - a.latitude) * radians;
  final lng = _longitudeDelta(b.longitude - a.longitude) * radians;
  final h =
      math.pow(math.sin(lat / 2), 2) +
      math.cos(a.latitude * radians) *
          math.cos(b.latitude * radians) *
          math.pow(math.sin(lng / 2), 2);
  return 12742000 * math.asin(math.sqrt(h.clamp(0.0, 1.0)));
}

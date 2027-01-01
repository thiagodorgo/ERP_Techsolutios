/// Contrato da navegação dentro do app (D-DONO-0101).
enum NavMode { off, open, aws }

enum NavLeg { pickup, dropoff }

enum NavRouteReason { start, offRoute }

class NavPoint {
  const NavPoint(this.latitude, this.longitude);

  final double latitude;
  final double longitude;
}

class NavStep {
  const NavStep({
    required this.index,
    required this.type,
    required this.distanceMeters,
    required this.durationSeconds,
    required this.geometryOffset,
    this.modifier,
    this.roadName,
    this.exitNumber,
  });

  final int index;
  final String type;
  final String? modifier;
  final String? roadName;
  final int? exitNumber;
  final double distanceMeters;
  final double durationSeconds;
  final int geometryOffset;
}

class NavRoute {
  const NavRoute({
    required this.routeId,
    required this.distanceMeters,
    required this.durationSeconds,
    required this.geometry,
    required this.steps,
    required this.attribution,
  });

  final String routeId;
  final double distanceMeters;
  final double durationSeconds;
  final List<NavPoint> geometry;
  final List<NavStep> steps;
  final String attribution;
}

class NavFix {
  const NavFix({
    required this.point,
    required this.accuracyMeters,
    required this.speedMps,
    required this.headingDegrees,
    required this.at,
  });

  final NavPoint point;
  final double accuracyMeters;
  final double speedMps;
  final double headingDegrees;
  final DateTime at;
}

enum NavStatus { onRoute, offRoute, arrived, weakSignal }

class NavState {
  const NavState({
    required this.status,
    required this.snapped,
    required this.remainingMeters,
    required this.remainingSeconds,
    required this.metersToNextStep,
    this.nextStep,
    this.say,
  });

  final NavStatus status;
  final NavPoint snapped;
  final double remainingMeters;
  final double remainingSeconds;
  final double metersToNextStep;
  final NavStep? nextStep;

  /// Frase a falar agora; nula quando não há nada novo a dizer.
  final String? say;
}

/// Motor puro: sem rede, sem tela, sem relógio próprio.
abstract class NavEngine {
  void load(NavRoute route);
  NavState update(NavFix fix);
}

/// Busca a rota no servidor do ERP.
abstract class NavRouteSource {
  Future<NavRoute> fetch({
    required String workOrderId,
    required NavLeg leg,
    required NavFix from,
    required NavRouteReason reason,
  });
}

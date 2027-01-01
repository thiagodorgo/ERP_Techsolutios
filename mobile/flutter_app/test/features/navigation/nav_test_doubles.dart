import 'dart:async';

import 'package:erp_techsolutions_mobile/features/navigation/application/nav_controller.dart';
import 'package:erp_techsolutions_mobile/features/navigation/data/nav_fix_source.dart';
import 'package:erp_techsolutions_mobile/features/navigation/data/nav_screen_awake.dart';
import 'package:erp_techsolutions_mobile/features/navigation/data/nav_voice.dart';
import 'package:erp_techsolutions_mobile/features/navigation/domain/nav_contract.dart';

const step = NavStep(
  index: 0,
  type: 'turn',
  modifier: 'right',
  roadName: 'Rua de teste',
  distanceMeters: 100,
  durationSeconds: 20,
  geometryOffset: 0,
);
const route = NavRoute(
  routeId: 'route-test',
  distanceMeters: 1000,
  durationSeconds: 300,
  geometry: [NavPoint(-23, -46), NavPoint(-23.01, -46.01)],
  steps: [step],
  attribution: 'Fornecedor de teste',
);

NavFix fix([int seconds = 0]) => NavFix(
  point: const NavPoint(-23, -46),
  accuracyMeters: 5,
  speedMps: 10,
  headingDegrees: 90,
  at: DateTime.utc(2027, 1, 1).add(Duration(seconds: seconds)),
);

class TestEngine implements NavEngine {
  NavStatus status = NavStatus.onRoute;
  String? say = 'Vire à direita';
  int updates = 0;
  int loads = 0;
  @override
  void load(NavRoute route) {
    loads++;
  }

  @override
  NavState update(NavFix fix) {
    updates++;
    return NavState(
      status: status,
      snapped: fix.point,
      remainingMeters: 900,
      remainingSeconds: 280,
      metersToNextStep: 100,
      nextStep: step,
      say: say,
    );
  }
}

class TestFixes implements NavFixSource {
  late final stream = StreamController<NavFix>.broadcast(sync: true);
  @override
  Stream<NavFix> watch() => stream.stream;
}

class TestRoutes implements NavRouteSource {
  final reasons = <NavRouteReason>[];
  Object? failure;
  Completer<NavRoute>? pending;
  @override
  Future<NavRoute> fetch({
    required String workOrderId,
    required NavLeg leg,
    required NavFix from,
    required NavRouteReason reason,
  }) async {
    reasons.add(reason);
    if (failure != null) throw failure!;
    if (pending != null) return pending!.future;
    return route;
  }
}

class TestVoice implements NavVoice {
  final phrases = <String>[];
  int stops = 0;
  @override
  bool muted = false;
  @override
  Future<void> say(String text) async {
    phrases.add(text);
  }

  @override
  Future<void> stop() async {
    stops++;
  }
}

class TestAwake implements NavScreenAwake {
  bool enabled = false;
  int enables = 0;
  int disables = 0;
  @override
  Future<void> enable() async {
    enabled = true;
    enables++;
  }

  @override
  Future<void> disable() async {
    enabled = false;
    disables++;
  }
}

class NavRig {
  final engine = TestEngine();
  final fixes = TestFixes();
  final routes = TestRoutes();
  final voice = TestVoice();
  final awake = TestAwake();
  DateTime now = DateTime.utc(2027, 1, 1);
  late final controller = NavController(
    workOrderId: 'work-test',
    leg: NavLeg.pickup,
    engine: engine,
    routes: routes,
    fixes: fixes,
    voice: voice,
    awake: awake,
    online: true,
    now: () => now,
  );

  Future<void> boot() async {
    controller.start();
    fixes.stream.add(fix());
    await flush();
  }

  Future<void> flush() async {
    // Drena microtarefas; nenhum tempo de parede ou retry de asserção.
    for (var i = 0; i < 20; i++) {
      await Future<void>.value();
    }
  }

  Future<void> close() async {
    await controller.close();
    await fixes.stream.close();
    controller.dispose();
  }
}

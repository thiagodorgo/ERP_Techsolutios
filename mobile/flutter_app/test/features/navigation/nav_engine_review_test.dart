import 'package:flutter_test/flutter_test.dart';
import 'package:erp_techsolutions_mobile/features/navigation/domain/nav_contract.dart';
import 'package:erp_techsolutions_mobile/features/navigation/domain/nav_engine.dart';

import 'nav_engine_test.dart' as sim;

void main() {
  test('C01 rodovia: leituras precisas a cada dez segundos seguem a rota', () {
    final engine = createNavEngine()
      ..load(sim.route([sim.point(0), sim.point(2000)], distance: 2000));
    final drive = sim.Drive(engine);
    drive.fix(sim.point(0), speed: 25);
    final positions = [250.0, 500.0, 750.0];
    final states = [
      for (final east in positions)
        drive.fix(sim.point(east), speed: 25, dt: 10),
    ];
    expect(states.map((s) => s.status), everyElement(NavStatus.onRoute));
    for (var i = 0; i < states.length; i++) {
      expect(states[i].remainingMeters, closeTo(2000 - positions[i], 1));
    }
  });

  test('C02 trânsito lento: avanço acumulado não vira desvio', () {
    final engine = createNavEngine()
      ..load(sim.route([sim.point(0), sim.point(500)], distance: 500));
    final drive = sim.Drive(engine);
    drive.fix(sim.point(0), speed: 0.5);
    late NavState state;
    for (var n = 1; n <= 160; n++) {
      state = drive.fix(sim.point(n * 0.5), speed: 0.5);
      expect(state.status, NavStatus.onRoute);
    }
    expect(state.remainingMeters, closeTo(420, 10));
  });

  test('C03 manobras próximas: depois da primeira anuncia a próxima', () {
    final engine = createNavEngine()
      ..load(
        sim.route(
          [sim.point(0), sim.point(100), sim.point(108), sim.point(300)],
          steps: [
            sim.step(0, 1),
            sim.step(1, 2, modifier: 'left', road: 'Rua Seguinte'),
            sim.step(2, 3, type: 'arrive'),
          ],
        ),
      );
    final drive = sim.Drive(engine);
    drive.fix(sim.point(0));
    drive.to(sim.point(100));
    final next = drive.fix(sim.point(102));
    expect(next.nextStep!.index, 1);
    expect(next.metersToNextStep, closeTo(6, 0.1));
    expect(next.say, 'Vire à esquerda, na via Rua Seguinte.');
  });
}

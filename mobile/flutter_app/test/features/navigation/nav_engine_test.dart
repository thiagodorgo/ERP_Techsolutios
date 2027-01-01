import 'dart:math' as math;

import 'package:flutter_test/flutter_test.dart';
import 'package:erp_techsolutions_mobile/features/navigation/domain/nav_contract.dart';
import 'package:erp_techsolutions_mobile/features/navigation/domain/nav_engine.dart';
import 'package:erp_techsolutions_mobile/features/navigation/domain/nav_phrases.dart';

const _metersPerDegree = 111194.92664455874;
NavPoint point(double east, [double north = 0]) =>
    NavPoint(north / _metersPerDegree, east / _metersPerDegree);

NavStep step(
  int index,
  int offset, {
  String type = 'turn',
  String? modifier = 'right',
  String? road = 'Rua das Flores',
  int? exit,
}) => NavStep(
  index: index,
  type: type,
  modifier: modifier,
  roadName: road,
  exitNumber: exit,
  distanceMeters: 100,
  durationSeconds: 10,
  geometryOffset: offset,
);

NavRoute route(
  List<NavPoint> points, {
  List<NavStep>? steps,
  double distance = 1200,
  double seconds = 120,
}) => NavRoute(
  routeId: 'simulada',
  distanceMeters: distance,
  durationSeconds: seconds,
  geometry: points,
  steps: steps ?? [step(0, points.length - 1, type: 'arrive')],
  attribution: 'Simulação',
);

/// Percorre a linha em leituras regulares, sem relógio real, timer ou sleep.
class Drive {
  Drive(this.engine);
  final NavEngine engine;
  double seconds = 0;
  NavPoint? previous;
  final states = <NavState>[];
  final phrases = <String>[];

  NavState fix(
    NavPoint p, {
    double speed = 10,
    double heading = 90,
    double accuracy = 4,
    double dt = 1,
  }) {
    seconds += dt;
    final state = engine.update(
      NavFix(
        point: p,
        accuracyMeters: accuracy,
        speedMps: speed,
        headingDegrees: heading,
        at: DateTime.utc(
          2027,
        ).add(Duration(microseconds: (seconds * 1000000).round())),
      ),
    );
    previous = p;
    states.add(state);
    if (state.say != null) phrases.add(state.say!);
    return state;
  }

  NavState to(NavPoint end, {double speed = 10}) {
    final start = previous ?? end;
    final dx = (end.longitude - start.longitude) * _metersPerDegree;
    final dy = (end.latitude - start.latitude) * _metersPerDegree;
    final distance = math.sqrt(dx * dx + dy * dy);
    final count = math.max(1, (distance / 10).ceil());
    final heading = (math.atan2(dx, dy) * 180 / math.pi + 360) % 360;
    late NavState state;
    for (var n = 1; n <= count; n++) {
      state = fix(
        NavPoint(
          start.latitude + (end.latitude - start.latitude) * n / count,
          start.longitude + (end.longitude - start.longitude) * n / count,
        ),
        speed: speed,
        heading: heading,
        dt: math.max(0.1, distance / count / speed),
      );
    }
    return state;
  }
}

void main() {
  late NavEngine engine;
  late Drive drive;
  setUp(() {
    engine = createNavEngine();
    drive = Drive(engine);
  });

  test(
    'T01 cidade: encaixe, próxima manobra, distância e tempo até chegada',
    () {
      engine.load(
        route(
          [point(0), point(300), point(300, 300)],
          distance: 600,
          seconds: 60,
          steps: [
            step(0, 1),
            step(1, 2, type: 'arrive'),
          ],
        ),
      );
      drive.fix(point(0));
      final half = drive.to(point(150));
      expect(half.snapped.latitude, closeTo(0, 1e-8));
      expect(half.remainingMeters, closeTo(450, 0.1));
      expect(half.remainingSeconds, closeTo(45, 0.1));
      expect(half.nextStep!.index, 0);
      expect(half.metersToNextStep, closeTo(150, 0.1));
      drive.to(point(300));
      final turning = drive.to(point(300, 100));
      expect(turning.nextStep!.type, 'arrive');
      final arrived = drive.to(point(300, 300));
      expect(arrived.status, NavStatus.arrived);
      expect(arrived.remainingMeters, 0);
      expect(arrived.remainingSeconds, 0);
      expect(arrived.nextStep, isNull);
      expect(
        drive.phrases.where((s) => s == 'Você chegou ao destino.'),
        hasLength(1),
      );
      expect(drive.fix(point(300, 300)).say, isNull);
    },
  );

  test('T02 rodovia: avisos 500 m, 200 m e agora sem repetição', () {
    engine.load(
      route(
        [point(0), point(1000), point(1200)],
        steps: [
          step(0, 1, type: 'exit_highway'),
          step(1, 2, type: 'arrive'),
        ],
      ),
    );
    drive.fix(point(0), speed: 25);
    drive.to(point(950), speed: 25);
    final exits = drive.phrases.where((s) => s.contains('rodovia')).toList();
    expect(exits, [
      'Em 500 metros, saia da rodovia à direita, na via Rua das Flores.',
      'Em 200 metros, saia da rodovia à direita, na via Rua das Flores.',
      'Saia da rodovia à direita, na via Rua das Flores.',
    ]);
    for (var n = 0; n < 5; n++) {
      expect(drive.fix(point(950), speed: 25).say, isNull);
    }
  });

  test('T03 velocidade muda antecipação sem rearmar estágio', () {
    final r = route([point(0), point(500), point(700)], steps: [step(0, 1)]);
    engine.load(r);
    expect(drive.fix(point(0), speed: 10).say, isNull);
    final highway = createNavEngine()..load(r);
    final fast = Drive(highway);
    expect(fast.fix(point(0), speed: 30).say, contains('500 metros'));
    expect(fast.fix(point(0), speed: 0).say, isNull);
    expect(fast.fix(point(0), speed: 30).say, isNull);
  });

  test(
    'T04 erro de caminho: só três leituras ruins consecutivas indicam desvio',
    () {
      engine.load(route([point(0), point(1000)]));
      drive.fix(point(0));
      expect(drive.fix(point(0, 70)).status, NavStatus.onRoute);
      expect(drive.fix(point(0, 70)).status, NavStatus.onRoute);
      final off = drive.fix(point(0, 70));
      expect(off.status, NavStatus.offRoute);
      expect(off.say, 'Você saiu da rota.');
      expect(drive.fix(point(0, 70)).say, isNull);
      expect(off.remainingMeters, 1200);
      final back = drive.fix(point(0));
      expect(back.status, NavStatus.onRoute);
      expect(drive.to(point(100)).remainingMeters, lessThan(1200));
    },
  );

  test('T05 leitura boa interrompe sequência de desvio', () {
    engine.load(route([point(0), point(1000)]));
    drive.fix(point(0));
    drive.fix(point(0, 70));
    drive.fix(point(0, 70));
    drive.fix(point(0));
    expect(drive.fix(point(0, 70)).status, NavStatus.onRoute);
  });

  test(
    'T06 túnel: precisão ruim congela posição, silencia manobra e limpa desvio',
    () {
      engine.load(route([point(0), point(500)], steps: [step(0, 1)]));
      drive.fix(point(0));
      final before = drive.to(point(200));
      drive.fix(point(200, 70));
      drive.fix(point(200, 70));
      final weak = drive.fix(point(450, 150), accuracy: 100);
      expect(weak.status, NavStatus.weakSignal);
      expect(weak.say, 'Sinal de GPS fraco.');
      expect(weak.remainingMeters, before.remainingMeters);
      expect(drive.fix(point(480), accuracy: 100).say, isNull);
      expect(drive.fix(point(200, 70)).status, NavStatus.onRoute);
      expect(drive.fix(point(210)).status, NavStatus.onRoute);
      expect(drive.phrases.where((s) => s.contains('Vire')), isEmpty);
    },
  );

  test('T07 lacuna temporal não salta para trecho distante', () {
    engine.load(route([point(0), point(1000)]));
    drive.fix(point(0));
    final state = drive.fix(point(800), dt: 60);
    expect(state.status, NavStatus.weakSignal);
    expect(state.remainingMeters, 1200);
    expect(drive.fix(point(20)).status, NavStatus.onRoute);
  });

  test('T08 GPS tremendo parado não avança nem repete aviso', () {
    engine.load(route([point(0), point(200), point(500)], steps: [step(0, 1)]));
    final start = drive.fix(point(0), speed: 0);
    for (final x in [4.0, 8.0, 3.0, 7.0, -3.0, 0.0]) {
      final state = drive.fix(
        point(x, 2),
        speed: 0.2,
        accuracy: 8,
        heading: x * 20,
      );
      expect(state.remainingMeters, start.remainingMeters);
      expect(state.say, isNull);
      expect(state.status, NavStatus.onRoute);
    }
  });

  test('T09 progresso nunca volta com GPS atrasado no espaço', () {
    engine.load(route([point(0), point(1000)]));
    drive.fix(point(0));
    final before = drive.to(point(200));
    final back = drive.fix(point(190));
    expect(back.remainingMeters, before.remainingMeters);
    expect(back.snapped.longitude, before.snapped.longitude);
  });

  test('T10 vias paralelas não capturam o encaixe do trecho atual', () {
    engine.load(route([point(0), point(500), point(500, 12), point(0, 12)]));
    drive.fix(point(0));
    drive.to(point(200));
    final drift = drive.fix(point(210, 10));
    expect(drift.snapped.latitude, closeTo(0, 1e-8));
    expect(drift.remainingMeters, greaterThan(800));
    expect(drift.status, NavStatus.onRoute);
  });

  test('T21 perto do retorno: rumo espúrio não salta para pista paralela', () {
    engine.load(route([point(0), point(200), point(200, 12), point(0, 12)]));
    drive.fix(point(0));
    final before = drive.to(point(180));
    final drift = drive.fix(point(180, 12), speed: 30, heading: 270);
    expect(drift.snapped.latitude, closeTo(0, 1e-8));
    expect(drift.remainingMeters, before.remainingMeters);
    expect(drift.status, NavStatus.onRoute);
  });

  test('T11 destino na outra mão: só chega depois do retorno', () {
    final points = [point(0), point(200), point(200, 12), point(0, 12)];
    engine.load(
      route(
        points,
        distance: 412,
        steps: [
          step(0, 1, type: 'u_turn'),
          step(1, 3, type: 'arrive'),
        ],
      ),
    );
    final start = drive.fix(point(0));
    expect(start.status, NavStatus.onRoute);
    expect(start.remainingMeters, 412);
    drive.to(point(200));
    drive.to(point(200, 12));
    final arrival = drive.to(point(0, 12));
    expect(arrival.status, NavStatus.arrived);
    expect(drive.phrases.any((s) => s.contains('retorno')), isTrue);
  });

  test('T12 rotatória: percurso completo e número da saída', () {
    final points = [
      point(0),
      point(100),
      point(120, 20),
      point(100, 40),
      point(80, 20),
      point(80, 100),
    ];
    engine.load(
      route(
        points,
        steps: [
          step(0, 1, type: 'roundabout_enter', exit: 3),
          step(1, 4, type: 'roundabout_exit', exit: 3),
          step(2, 5, type: 'arrive'),
        ],
      ),
    );
    drive.fix(points.first);
    for (final p in points.skip(1)) {
      drive.to(p, speed: 5);
    }
    expect(drive.states.last.status, NavStatus.arrived);
    expect(drive.phrases.any((s) => s.contains('saída 3')), isTrue);
    expect(
      drive.phrases.any((s) => s.contains('saída 3 da rotatória')),
      isTrue,
    );
    expect(drive.states.where((s) => s.status == NavStatus.offRoute), isEmpty);
  });

  test('T13 orientação contrária requer sequência, sem consumir rota', () {
    engine.load(route([point(0), point(500)]));
    drive.fix(point(0));
    final before = drive.to(point(100));
    expect(drive.fix(point(90), heading: 270).status, NavStatus.onRoute);
    expect(drive.fix(point(80), heading: 270).status, NavStatus.onRoute);
    final wrong = drive.fix(point(70), heading: 270);
    expect(wrong.status, NavStatus.offRoute);
    expect(wrong.remainingMeters, before.remainingMeters);
  });

  test('T14 leitura repetida ou antiga não soma desvio nem fala', () {
    engine.load(route([point(0), point(500)]));
    drive.fix(point(0));
    final bad = NavFix(
      point: point(0, 80),
      accuracyMeters: 4,
      speedMps: 10,
      headingDegrees: 90,
      at: DateTime.utc(2027).add(const Duration(seconds: 2)),
    );
    engine.update(bad);
    for (var i = 0; i < 5; i++) {
      expect(engine.update(bad).status, NavStatus.onRoute);
      expect(engine.update(bad).say, isNull);
    }
    final old = NavFix(
      point: point(0, 80),
      accuracyMeters: 4,
      speedMps: 10,
      headingDegrees: 90,
      at: DateTime.utc(2026),
    );
    expect(engine.update(old).status, NavStatus.onRoute);
  });

  test('T15 load reinicia progresso, desvio, chegada e avisos', () {
    final r = route([point(0), point(100)], steps: [step(0, 1)]);
    engine.load(r);
    final first = drive.fix(point(0)).say;
    drive.to(point(100));
    engine.load(r);
    drive = Drive(engine);
    final fresh = drive.fix(point(0));
    expect(fresh.status, NavStatus.onRoute);
    expect(fresh.remainingMeters, 1200);
    expect(fresh.say, first);
  });

  test('T16 contrato inválido falha antes de substituir rota ativa', () {
    expect(
      () => engine.update(
        NavFix(
          point: point(0),
          accuracyMeters: 1,
          speedMps: 1,
          headingDegrees: 0,
          at: DateTime.utc(2027),
        ),
      ),
      throwsStateError,
    );
    expect(() => engine.load(route([])), throwsArgumentError);
    expect(() => engine.load(route([point(0), point(0)])), throwsArgumentError);
    engine.load(route([point(0), point(100)]));
    expect(
      () => engine.load(route([point(0), point(100)], steps: [step(0, 2)])),
      throwsArgumentError,
    );
    expect(drive.fix(point(0)).remainingMeters, 1200);
  });

  test('T17 dados não finitos e precisão negativa viram sinal fraco', () {
    engine.load(route([point(0), point(100)]));
    expect(
      drive.fix(const NavPoint(double.nan, 0)).status,
      NavStatus.weakSignal,
    );
    expect(drive.fix(point(0), accuracy: -1).status, NavStatus.weakSignal);
    expect(
      drive.fix(point(0), speed: double.infinity).status,
      NavStatus.weakSignal,
    );
    expect(
      drive.fix(point(0), heading: double.nan).status,
      NavStatus.weakSignal,
    );
    expect(drive.fix(point(0)).status, NavStatus.onRoute);
  });

  test('T18 vértices repetidos e listas externas não corrompem a viagem', () {
    final points = [point(0), point(0), point(100), point(100)];
    engine.load(route(points));
    points.clear();
    drive.fix(point(0));
    expect(drive.to(point(100)).status, NavStatus.arrived);
  });

  test('T19 frases de todos os tipos, retorno, rotatória e via opcional', () {
    final expected = {
      'depart': 'Siga à direita.',
      'continue': 'Continue à direita.',
      'turn': 'Vire à direita.',
      'keep': 'Mantenha-se à direita.',
      'ramp': 'Pegue a rampa à direita.',
      'enter_highway': 'Entre na rodovia.',
      'exit_highway': 'Saia da rodovia à direita.',
      'u_turn': 'Faça o retorno.',
      'roundabout_enter': 'Na rotatória, pegue a saída 2.',
      'roundabout_exit': 'Pegue a saída 2 da rotatória.',
      'arrive': 'O destino está à frente.',
      'other': 'Siga em frente.',
    };
    for (final entry in expected.entries) {
      expect(
        navInstruction(step(0, 1, type: entry.key, road: null, exit: 2)),
        entry.value,
      );
    }
    expect(
      navInstruction(step(0, 1, road: ' Avenida  Central ')),
      'Vire à direita, na via Avenida Central.',
    );
    expect(
      navInstruction(step(0, 1, type: 'roundabout_enter', road: null)),
      'Entre na rotatória.',
    );
    expect(
      navInstruction(step(0, 1, type: 'roundabout_exit', road: null)),
      'Saia da rotatória.',
    );
    expect(
      navInstruction(step(0, 1, type: 'desconhecido', road: '')),
      'Siga em frente.',
    );
  });

  test(
    'T20 modificadores em português e aviso nunca afirma chegada antecipada',
    () {
      for (final entry in {
        'left': 'à esquerda',
        'slight_left': 'levemente à esquerda',
        'slight_right': 'levemente à direita',
        'sharp_left': 'acentuadamente à esquerda',
        'sharp_right': 'acentuadamente à direita',
        'straight': 'em frente',
      }.entries) {
        expect(
          navInstruction(step(0, 1, modifier: entry.key, road: null)),
          entry.key == 'straight' ? 'Siga em frente.' : 'Vire ${entry.value}.',
        );
      }
      expect(
        navInstruction(step(0, 1, type: 'arrive', road: null), meters: 200),
        'Em 200 metros, o destino está à frente.',
      );
    },
  );
}

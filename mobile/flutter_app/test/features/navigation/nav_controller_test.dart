import 'dart:async';

import 'package:erp_techsolutions_mobile/features/navigation/application/nav_controller.dart';
import 'package:erp_techsolutions_mobile/features/navigation/data/nav_route_source.dart';
import 'package:erp_techsolutions_mobile/features/navigation/domain/nav_contract.dart';
import 'package:flutter_test/flutter_test.dart';

import 'nav_test_doubles.dart';

void main() {
  late NavRig rig;
  setUp(() => rig = NavRig());
  tearDown(() => rig.close());

  test(
    'T-01 carrega uma rota e usa voz e tela acesa durante navegação',
    () async {
      await rig.boot();
      expect(rig.controller.phase, NavPhase.navigating);
      expect(rig.routes.reasons, [NavRouteReason.start]);
      expect(rig.voice.phrases, ['Vire à direita']);
      expect(rig.awake.enabled, isTrue);
      expect(rig.controller.heading, 90);
    },
  );

  test('T-02 sem internet continua atualizando rota sem recalcular', () async {
    await rig.boot();
    rig.controller.setOnline(false);
    rig.engine.status = NavStatus.offRoute;
    rig.fixes.stream.add(fix(1));
    await rig.flush();
    expect(rig.engine.updates, 2);
    expect(rig.controller.route, same(route));
    expect(rig.routes.reasons, [NavRouteReason.start]);
    expect(rig.controller.recalculations, 0);
  });

  test('T-03 recálculo tem intervalo e teto inclusive quando falha', () async {
    await rig.boot();
    rig.routes.failure = const NavRouteFailure(NavFailure.unavailable);
    rig.engine.status = NavStatus.offRoute;
    for (var i = 0; i < 10; i++) {
      rig.fixes.stream.add(fix(i));
      await rig.flush();
    }
    expect(rig.controller.recalculations, 1);
    for (var i = 1; i < 6; i++) {
      rig.now = rig.now.add(const Duration(seconds: 31));
      rig.fixes.stream.add(fix(i * 31));
      await rig.flush();
    }
    expect(rig.controller.recalculations, 3);
    expect(rig.routes.reasons.length, 4);
    expect(rig.controller.route, same(route));
    expect(rig.controller.message, contains('Limite'));
  });

  test('T-04 429 interrompe tentativas sem apagar rota carregada', () async {
    await rig.boot();
    rig.routes.failure = const NavRouteFailure(NavFailure.limit);
    rig.engine.status = NavStatus.offRoute;
    rig.fixes.stream.add(fix(1));
    await rig.flush();
    rig.now = rig.now.add(const Duration(minutes: 2));
    rig.fixes.stream.add(fix(120));
    await rig.controller.retry();
    expect(rig.routes.reasons.length, 2);
    expect(rig.controller.canRetry, isFalse);
    expect(rig.controller.route, same(route));
  });

  test(
    'T-05 sem rota não tenta rede enquanto offline; retry ao voltar',
    () async {
      rig.controller.setOnline(false);
      await rig.boot();
      expect(rig.controller.phase, NavPhase.error);
      expect(rig.routes.reasons, isEmpty);
      rig.controller.setOnline(true);
      await rig.controller.retry();
      await rig.flush();
      expect(rig.controller.phase, NavPhase.navigating);
    },
  );

  test('T-06 silenciar interrompe voz e impede novas frases', () async {
    await rig.boot();
    rig.controller.toggleMuted();
    rig.fixes.stream.add(fix(1));
    await rig.flush();
    expect(rig.voice.phrases.length, 1);
    expect(rig.voice.stops, 1);
    rig.controller.toggleMuted();
    rig.fixes.stream.add(fix(2));
    await rig.flush();
    expect(rig.voice.phrases.length, 2);
  });

  test('T-07 chegou libera recursos e não executa mutação de OS', () async {
    await rig.boot();
    rig.engine.status = NavStatus.arrived;
    rig.fixes.stream.add(fix(1));
    await rig.flush();
    expect(rig.controller.phase, NavPhase.arrived);
    expect(rig.awake.enabled, isFalse);
    expect(rig.voice.stops, 1);
    rig.fixes.stream.add(fix(2));
    expect(rig.engine.updates, 2);
  });

  test(
    'T-08 sair durante rede descarta resposta tardia e libera recursos',
    () async {
      rig.routes.pending = Completer<NavRoute>();
      rig.controller.start();
      rig.fixes.stream.add(fix());
      expect(rig.controller.phase, NavPhase.loading);
      await rig.controller.close();
      rig.routes.pending!.complete(route);
      await rig.flush();
      expect(rig.controller.phase, NavPhase.closed);
      expect(rig.controller.route, isNull);
      expect(rig.engine.loads, 0);
      expect(rig.awake.enables, 0);
      expect(rig.fixes.stream.hasListener, isFalse);
    },
  );

  test('T-09 recusa de acesso remove orientação e encerra recursos', () async {
    await rig.boot();
    rig.routes.failure = const NavRouteFailure(NavFailure.forbidden);
    rig.engine.status = NavStatus.offRoute;
    rig.fixes.stream.add(fix(1));
    await rig.flush();
    expect(rig.controller.route, isNull);
    expect(rig.controller.phase, NavPhase.error);
    expect(rig.awake.enabled, isFalse);
    expect(rig.controller.canRetry, isFalse);
  });

  test('T-10 falha inicial admite somente três tentativas manuais', () async {
    rig.routes.failure = const NavRouteFailure(NavFailure.unavailable);
    await rig.boot();
    for (var i = 0; i < 5; i++) {
      await rig.controller.retry();
    }
    expect(rig.routes.reasons.length, 3);
    expect(rig.controller.canRetry, isFalse);
  });

  test(
    'T-11 perda do serviço de posição informa erro sem inventar posição',
    () async {
      rig.controller.start();
      rig.fixes.stream.addError(StateError('private-location-error'));
      await rig.flush();
      expect(rig.controller.phase, NavPhase.error);
      expect(rig.controller.message, contains('consentimento'));
      expect(rig.controller.message, isNot(contains('private-location-error')));
      expect(rig.routes.reasons, isEmpty);
    },
  );

  test(
    'T-23 minimizado libera tela e mantém posição e voz; voltar reativa só durante viagem',
    () async {
      await rig.boot();
      rig.controller.setForeground(false);
      await rig.flush();
      expect(rig.awake.enabled, isFalse);
      rig.fixes.stream.add(fix(1));
      await rig.flush();
      expect(rig.engine.updates, 2);
      expect(rig.voice.phrases.length, 2);
      expect(rig.fixes.stream.hasListener, isTrue);
      rig.controller.setForeground(true);
      await rig.flush();
      expect(rig.awake.enabled, isTrue);
      rig.engine.status = NavStatus.arrived;
      rig.fixes.stream.add(fix(2));
      await rig.flush();
      rig.controller.setForeground(false);
      rig.controller.setForeground(true);
      await rig.flush();
      expect(rig.awake.enabled, isFalse);
      expect(rig.fixes.stream.hasListener, isFalse);
    },
  );

  test(
    'T-29 término da localização por permissão ou consentimento encerra recursos',
    () async {
      await rig.boot();
      await rig.fixes.stream.close();
      await rig.flush();
      expect(rig.controller.phase, NavPhase.error);
      expect(rig.controller.message, contains('consentimento'));
      expect(rig.awake.enabled, isFalse);
      expect(rig.voice.stops, 1);
      expect(rig.controller.route, same(route));
    },
  );
  for (final fails in [false, true]) {
    test(
      'T-C01-LOC resposta tardia ${fails ? "de erro" : "de sucesso"} não retoma localização encerrada',
      () async {
        rig.routes.pending = Completer<NavRoute>();
        rig.controller.start();
        rig.fixes.stream.add(fix());
        await rig.fixes.stream.close();
        await rig.flush();
        expect(rig.controller.phase, NavPhase.error);
        final stoppedMessage = rig.controller.message;
        if (fails) {
          rig.routes.pending!.completeError(
            const NavRouteFailure(NavFailure.unavailable),
          );
        } else {
          rig.routes.pending!.complete(route);
        }
        await rig.flush();
        expect(rig.controller.phase, NavPhase.error);
        expect(rig.controller.message, stoppedMessage);
        expect(rig.controller.route, isNull);
        expect(rig.engine.loads, 0);
        expect(rig.voice.phrases, isEmpty);
        expect(rig.awake.enabled, isFalse);
      },
    );
  }

  test(
    'T-C01-PERM recusa do servidor no recálculo minimizado encerra orientação e novas posições',
    () async {
      await rig.boot();
      rig.controller.setForeground(false);
      await rig.flush();
      rig.routes.failure = const NavRouteFailure(NavFailure.forbidden);
      rig.engine.status = NavStatus.offRoute;
      rig.fixes.stream.add(fix(1));
      await rig.flush();
      final updates = rig.engine.updates;
      final spoken = rig.voice.phrases.length;
      rig.fixes.stream.add(fix(2));
      rig.controller.setForeground(true);
      await rig.flush();
      expect(rig.controller.route, isNull);
      expect(rig.controller.progress, isNull);
      expect(rig.controller.phase, NavPhase.error);
      expect(rig.controller.canRetry, isFalse);
      expect(rig.fixes.stream.hasListener, isFalse);
      expect(rig.engine.updates, updates);
      expect(rig.voice.phrases.length, spoken);
      expect(rig.awake.enabled, isFalse);
    },
  );
  test(
    'T-C01-ARRIVAL recálculo tardio preserva chegada e recursos encerrados',
    () async {
      await rig.boot();
      rig.routes.pending = Completer<NavRoute>();
      rig.engine.status = NavStatus.offRoute;
      rig.fixes.stream.add(fix(1));
      await rig.flush();
      rig.engine.status = NavStatus.arrived;
      rig.fixes.stream.add(fix(2));
      await rig.flush();
      expect(rig.controller.phase, NavPhase.arrived);
      final updates = rig.engine.updates;
      final spoken = rig.voice.phrases.length;
      // Uma rota nova carregada não pode reabrir uma viagem já chegada.
      rig.engine.status = NavStatus.onRoute;
      rig.routes.pending!.complete(route);
      await rig.flush();
      expect(rig.controller.phase, NavPhase.arrived);
      expect(rig.controller.message, isNull);
      expect(rig.engine.loads, 1);
      expect(rig.engine.updates, updates);
      expect(rig.voice.phrases.length, spoken);
      expect(rig.fixes.stream.hasListener, isFalse);
      expect(rig.awake.enabled, isFalse);
    },
  );
}

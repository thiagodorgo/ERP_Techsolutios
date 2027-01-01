import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:erp_techsolutions_mobile/features/navigation/data/nav_device_session.dart';
import 'package:erp_techsolutions_mobile/features/navigation/data/nav_fix_source.dart';
import 'package:erp_techsolutions_mobile/features/navigation/data/nav_screen_awake.dart';
import 'package:erp_techsolutions_mobile/features/navigation/data/nav_voice.dart';
import 'package:erp_techsolutions_mobile/features/navigation/domain/nav_contract.dart';

class VoiceFake implements NavVoice {
  int stopped = 0;
  bool failStop = false;
  Completer<void>? stopping;
  @override
  bool muted = false;
  @override
  Future<void> say(String text) async {}
  @override
  Future<void> stop() async {
    stopped++;
    await stopping?.future;
    if (failStop) throw StateError('voice');
  }
}

class AwakeFake implements NavScreenAwake {
  bool awake = false;
  bool failEnable = false;
  int disables = 0;
  Completer<void>? enabling;
  @override
  Future<void> enable() async {
    await enabling?.future;
    awake = true;
    if (failEnable) throw StateError('screen');
  }

  @override
  Future<void> disable() async {
    disables++;
    awake = false;
  }
}

class FixSourceFake implements NavFixSource {
  FixSourceFake({bool broadcast = false})
    : controller = broadcast
          ? StreamController<NavFix>.broadcast()
          : StreamController<NavFix>();
  final StreamController<NavFix> controller;
  @override
  Stream<NavFix> watch() => controller.stream;
}

class _EventTurn {
  Future<void> pump() => Future<void>(() {});
}

void _sessionTest(
  String name,
  Future<void> Function(_EventTurn) body, {
  Timeout? timeout,
}) => test(name, () => body(_EventTurn()), timeout: timeout);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late VoiceFake voice;
  late AwakeFake screen;
  late FixSourceFake fixes;
  late NavDeviceSession session;
  late List<String> warnings;
  void reset() {
    voice = VoiceFake();
    screen = AwakeFake();
    fixes = FixSourceFake();
    warnings = [];
    session = NavDeviceSession(
      voice: voice,
      screen: screen,
      fixes: fixes,
      onFix: (_) {},
      onWarning: warnings.add,
    );
  }

  _sessionTest('conferência: erro tardio da sessão anterior preserva a nova', (
    t,
  ) async {
    reset();
    fixes = FixSourceFake(broadcast: true);
    final handling = Completer<void>();
    var received = 0;
    session = NavDeviceSession(
      voice: voice,
      screen: screen,
      fixes: fixes,
      onFix: (_) {
        received++;
        return handling.future;
      },
      onWarning: warnings.add,
    );
    await session.start();
    fixes.controller.add(
      NavFix(
        point: const NavPoint(-23, -46),
        accuracyMeters: 5,
        speedMps: 1,
        headingDegrees: 0,
        at: DateTime.utc(2027),
      ),
    );
    await t.pump();
    expect(received, 1);
    await session.stop();
    await session.start();
    handling.completeError(StateError('old_engine'));
    await t.pump();
    try {
      expect(screen.awake, isTrue);
      expect(fixes.controller.hasListener, isTrue);
      expect(voice.stopped, 1);
      expect(warnings, isEmpty);
    } finally {
      await session.stop();
    }
  }, timeout: const Timeout(Duration(seconds: 30)));

  _sessionTest('acesa só navegando; saída e chegada liberam tudo', (t) async {
    reset();
    expect(screen.awake, isFalse);
    expect(fixes.controller.hasListener, isFalse);
    await session.start();
    await session.start();
    expect(screen.awake, isTrue);
    expect(fixes.controller.hasListener, isTrue);
    await session.stop();
    expect(screen.awake, isFalse);
    expect(fixes.controller.hasListener, isFalse);
    expect(voice.stopped, 1);
    await session.stop();
    expect(screen.awake, isFalse);
  }, timeout: const Timeout(Duration(seconds: 30)));

  _sessionTest('minimizado libera tela e mantém GPS; encerrar cancela GPS', (
    t,
  ) async {
    reset();
    await session.start();
    session.didChangeAppLifecycleState(AppLifecycleState.paused);
    await t.pump();
    expect(screen.awake, isFalse);
    expect(fixes.controller.hasListener, isTrue);
    session.didChangeAppLifecycleState(AppLifecycleState.resumed);
    await t.pump();
    expect(screen.awake, isTrue);
    session.didChangeAppLifecycleState(AppLifecycleState.detached);
    await t.pump();
    expect(screen.awake, isFalse);
    expect(fixes.controller.hasListener, isFalse);
    session.didChangeAppLifecycleState(AppLifecycleState.resumed);
    await t.pump();
    expect(screen.awake, isFalse);
  }, timeout: const Timeout(Duration(seconds: 30)));

  _sessionTest('erro de sinal avisa e fluxo encerrado solta recursos', (
    t,
  ) async {
    reset();
    await session.start();
    fixes.controller.addError(const NavSignalUnavailable());
    await t.pump();
    expect(warnings.single, contains('Sinal de localização'));
    expect(screen.awake, isTrue);
    await fixes.controller.close();
    await t.pump();
    expect(screen.awake, isFalse);
    expect(voice.stopped, 1);
  }, timeout: const Timeout(Duration(seconds: 30)));

  _sessionTest('erro ao ativar e erro no motor sempre liberam tela', (t) async {
    reset();
    screen.failEnable = true;
    await expectLater(session.start(), throwsStateError);
    expect(screen.awake, isFalse);
    expect(fixes.controller.hasListener, isFalse);
    screen.failEnable = false;
    session = NavDeviceSession(
      voice: voice,
      screen: screen,
      fixes: fixes,
      onFix: (_) => throw StateError('engine'),
      onWarning: warnings.add,
    );
    await session.start();
    fixes.controller.add(
      NavFix(
        point: const NavPoint(-23, -46),
        accuracyMeters: 5,
        speedMps: 1,
        headingDegrees: 0,
        at: DateTime.utc(2027),
      ),
    );
    await t.pump();
    expect(screen.awake, isFalse);
    expect(fixes.controller.hasListener, isFalse);
    expect(warnings.single, contains('Navegação interrompida'));
  }, timeout: const Timeout(Duration(seconds: 30)));

  _sessionTest('falha no stop da voz ainda libera a tela', (t) async {
    reset();
    await session.start();
    voice.failStop = true;
    await expectLater(session.stop(), throwsStateError);
    expect(screen.awake, isFalse);
    expect(fixes.controller.hasListener, isFalse);
  }, timeout: const Timeout(Duration(seconds: 30)));

  _sessionTest('sair enquanto enable aguarda não reativa tela nem GPS', (
    t,
  ) async {
    reset();
    screen.enabling = Completer<void>();
    final starting = session.start();
    await t.pump();
    final stopping = session.stop();
    screen.enabling!.complete();
    await Future.wait([starting, stopping]);
    expect(screen.awake, isFalse);
    expect(fixes.controller.hasListener, isFalse);
  }, timeout: const Timeout(Duration(seconds: 30)));

  _sessionTest('voz lenta não atrasa desligar tela nem cancelar GPS', (
    t,
  ) async {
    reset();
    await session.start();
    voice.stopping = Completer<void>();
    final stopping = session.stop();
    await t.pump();
    try {
      expect(screen.awake, isFalse);
      expect(fixes.controller.hasListener, isFalse);
      expect(voice.stopped, 1);
    } finally {
      voice.stopping!.complete();
      await stopping;
    }
  }, timeout: const Timeout(Duration(seconds: 30)));
}

import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_tts/flutter_tts.dart';
import 'package:erp_techsolutions_mobile/features/navigation/data/nav_voice.dart';

class MuteMemory implements NavMuteStore {
  bool value = false;
  @override
  Future<bool> read() async => value;
  @override
  Future<void> write(bool muted) async => value = muted;
}

class SpeechFake implements NavSpeechPort {
  final texts = <String>[];
  final pending = <Completer<void>>[];
  bool available = true;
  int stops = 0;
  Completer<bool>? initializing;
  @override
  Future<bool> initializePortuguese() async =>
      initializing == null ? available : await initializing!.future;
  @override
  Future<void> speak(String text) {
    texts.add(text);
    final done = Completer<void>();
    pending.add(done);
    return done.future;
  }

  @override
  Future<void> stop() async => stops++;
}

class HostTtsFake extends FlutterTts {
  bool? requestedFocus;
  @override
  Future<dynamic> speak(String text, {bool focus = false}) {
    requestedFocus = focus;
    return super.speak(text, focus: focus);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('uma frase por vez; igual ou menor urgência aguarda', (t) async {
    final port = SpeechFake();
    final voice = QueuedNavVoice(
      port: port,
      store: MuteMemory(),
      onWarning: (_) {},
    );
    final first = voice.say('Siga em frente.');
    await t.pump();
    final second = voice.say('Vire à direita.');
    await t.pump();
    expect(port.texts, ['Siga em frente.']);
    expect(port.stops, 0);
    port.pending[0].complete();
    await t.pump();
    expect(port.texts, ['Siga em frente.', 'Vire à direita.']);
    port.pending[1].complete();
    await Future.wait([first, second]);
  }, timeout: const Timeout(Duration(seconds: 30)));

  testWidgets('só prioridade maior interrompe e libera a fala antiga', (
    t,
  ) async {
    final port = SpeechFake();
    final voice = QueuedNavVoice(
      port: port,
      store: MuteMemory(),
      onWarning: (_) {},
    );
    final first = voice.say('Em duzentos metros, vire.');
    await t.pump();
    final urgent = voice.sayWithPriority(
      'Vire agora.',
      NavVoicePriority.urgent,
    );
    await t.pump();
    await first;
    expect(port.stops, 1);
    expect(port.texts.last, 'Vire agora.');
    final normal = voice.say('Continue.');
    final equal = voice.sayWithPriority('Atenção.', NavVoicePriority.urgent);
    await t.pump();
    expect(port.stops, 1);
    port.pending[1].complete();
    await t.pump();
    expect(port.texts.last, 'Continue.');
    port.pending[2].complete();
    await t.pump();
    port.pending[3].complete();
    await Future.wait([urgent, normal, equal]);
  }, timeout: const Timeout(Duration(seconds: 30)));

  testWidgets('stop limpa fila e fala ativa mesmo sem callback nativo', (
    t,
  ) async {
    final port = SpeechFake();
    final voice = QueuedNavVoice(
      port: port,
      store: MuteMemory(),
      onWarning: (_) {},
    );
    final first = voice.say('Siga.');
    await t.pump();
    final second = voice.say('Vire.');
    await voice.stop();
    await t.pump();
    await Future.wait([first, second]);
    expect(port.texts, ['Siga.']);
  }, timeout: const Timeout(Duration(seconds: 30)));

  testWidgets('stop durante inicialização não fala depois de sair', (t) async {
    final port = SpeechFake()..initializing = Completer<bool>();
    final voice = QueuedNavVoice(
      port: port,
      store: MuteMemory(),
      onWarning: (_) {},
    );
    final saying = voice.say('Siga.');
    await t.pump();
    await voice.stop();
    port.initializing!.complete(true);
    await t.pump();
    await saying;
    expect(port.texts, isEmpty);
  }, timeout: const Timeout(Duration(seconds: 30)));

  testWidgets(
    'silêncio interrompe, persiste e é restaurado em outra instância',
    (t) async {
      final store = MuteMemory();
      final port = SpeechFake();
      final voice = QueuedNavVoice(port: port, store: store, onWarning: (_) {});
      final first = voice.say('Siga.');
      await t.pump();
      voice.muted = true;
      await voice.preferenceSaved;
      await t.pump();
      await first;
      await voice.say('Não falar.');
      expect(port.stops, 1);
      final restored = QueuedNavVoice(
        port: port,
        store: store,
        onWarning: (_) {},
      );
      await restored.say('Também não falar.');
      expect(restored.muted, isTrue);
      expect(port.texts, ['Siga.']);
      restored.muted = false;
      await restored.preferenceSaved;
      expect(store.value, isFalse);
    },
  );

  testWidgets('sem português avisa uma vez e navegação segue sem fala', (
    t,
  ) async {
    final port = SpeechFake()..available = false;
    final warnings = <String>[];
    final voice = QueuedNavVoice(
      port: port,
      store: MuteMemory(),
      onWarning: warnings.add,
    );
    await voice.say('Siga.');
    await voice.say('Vire.');
    expect(port.texts, isEmpty);
    expect(warnings.single, contains('português indisponível'));
  }, timeout: const Timeout(Duration(seconds: 30)));

  testWidgets('erro nativo devolve foco e permite próxima instrução', (
    t,
  ) async {
    final port = SpeechFake();
    final warnings = <String>[];
    final voice = QueuedNavVoice(
      port: port,
      store: MuteMemory(),
      onWarning: warnings.add,
    );
    final first = voice.say('Siga.');
    await t.pump();
    port.pending.single.completeError(StateError('device'));
    await t.pump();
    await first;
    expect(port.stops, 1);
    expect(warnings.single, contains('Falha na voz'));
  }, timeout: const Timeout(Duration(seconds: 30)));

  test('adaptador pede pt-BR, conclusão e foco transitório por fala', () async {
    const channel = MethodChannel('flutter_tts');
    final calls = <MethodCall>[];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async {
          calls.add(call);
          return call.method == 'isLanguageAvailable' ? true : 1;
        });
    addTearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, null);
    }, timeout: const Timeout(Duration(seconds: 30)));
    final tts = HostTtsFake();
    final port = FlutterNavSpeechPort(tts);
    expect(await port.initializePortuguese(), isTrue);
    await port.speak('Vire à esquerda.');
    await port.stop();
    expect(calls.map((c) => c.method), [
      'isLanguageAvailable',
      'setLanguage',
      'awaitSpeakCompletion',
      'setQueueMode',
      'setAudioAttributesForNavigation',
      'speak',
      'stop',
    ]);
    expect(calls[0].arguments, 'pt-BR');
    expect(calls[1].arguments, 'pt-BR');
    expect(calls[2].arguments, true);
    expect(calls[3].arguments, 0);
    expect(tts.requestedFocus, isTrue);
    expect(calls[5].arguments, 'Vire à esquerda.');
  }, timeout: const Timeout(Duration(seconds: 30)));

  test('erro TTS por callback libera await sem retorno de speak', () async {
    const channel = MethodChannel('flutter_tts');
    final neverCompletes = Completer<Object?>();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) {
          if (call.method == 'speak') return neverCompletes.future;
          return Future.value(1);
        });
    addTearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, null);
    }, timeout: const Timeout(Duration(seconds: 30)));
    final tts = FlutterTts();
    final port = FlutterNavSpeechPort(tts);
    final result = expectLater(port.speak('Siga.'), throwsStateError);
    await tts.platformCallHandler(const MethodCall('speak.onError', 'device'));
    await result;
    await port.stop();
    neverCompletes.complete(0);
  }, timeout: const Timeout(Duration(seconds: 30)));
}

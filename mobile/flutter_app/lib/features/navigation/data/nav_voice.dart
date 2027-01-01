import 'dart:async';
import 'dart:collection';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_tts/flutter_tts.dart';

abstract class NavVoice {
  Future<void> say(String text);
  Future<void> stop();
  bool get muted;
  set muted(bool v);
}

enum NavVoicePriority { normal, urgent }

/// Opcional: a tela pode marcar uma instrução imediata como urgente.
abstract interface class NavPriorityVoice implements NavVoice {
  Future<void> sayWithPriority(String text, NavVoicePriority priority);
}

extension NavUrgentInstruction on NavVoice {
  Future<void> sayUrgent(String text) {
    final voice = this;
    return voice is NavPriorityVoice
        ? voice.sayWithPriority(text, NavVoicePriority.urgent)
        : voice.say(text);
  }
}

abstract interface class NavSpeechPort {
  Future<bool> initializePortuguese();
  Future<void> speak(String text);
  Future<void> stop();
}

abstract interface class NavMuteStore {
  Future<bool> read();
  Future<void> write(bool muted);
}

class SecureNavMuteStore implements NavMuteStore {
  const SecureNavMuteStore(this.storage);
  final FlutterSecureStorage storage;
  static const _key = 'navigation.voice.muted';

  @override
  Future<bool> read() async => await storage.read(key: _key) == 'true';

  @override
  Future<void> write(bool muted) =>
      storage.write(key: _key, value: muted.toString());
}

class FlutterNavSpeechPort implements NavSpeechPort {
  FlutterNavSpeechPort(this.tts) {
    tts.setErrorHandler((_) {
      final error = _error;
      if (error != null && !error.isCompleted) {
        error.completeError(StateError('voice_unavailable'));
      }
    });
  }
  final FlutterTts tts;
  Completer<dynamic>? _error;

  @override
  Future<bool> initializePortuguese() async {
    if (await tts.isLanguageAvailable('pt-BR') != true) return false;
    if (await tts.setLanguage('pt-BR') != 1) return false;
    await tts.awaitSpeakCompletion(true);
    await tts.setQueueMode(0);
    await tts.setAudioAttributesForNavigation();
    return true;
  }

  // O plugin pede AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK e devolve o foco
  // no fim, cancelamento, erro e stop. Não altera o volume global.
  @override
  Future<void> speak(String text) async {
    final error = Completer<dynamic>();
    _error = error;
    try {
      final result = await Future.any([
        tts.speak(text, focus: true),
        error.future,
      ]);
      if (result != 1) throw StateError('voice_unavailable');
    } finally {
      if (identical(_error, error)) _error = null;
    }
  }

  @override
  Future<void> stop() async {
    await tts.stop();
  }
}

class _Utterance {
  _Utterance(this.text, this.priority);
  final String text;
  final NavVoicePriority priority;
  final done = Completer<void>();
  final cancelled = Completer<void>();
  void finish() {
    if (!done.isCompleted) done.complete();
  }
}

/// Uma fala por vez. Só a prioridade maior interrompe; stop invalida também
/// falas ainda preparando o idioma. O silêncio é restaurado antes da primeira.
class QueuedNavVoice implements NavPriorityVoice {
  QueuedNavVoice({
    required this.port,
    required this.store,
    required this.onWarning,
  });

  factory QueuedNavVoice.native({required void Function(String) onWarning}) =>
      QueuedNavVoice(
        port: FlutterNavSpeechPort(FlutterTts()),
        store: const SecureNavMuteStore(FlutterSecureStorage()),
        onWarning: onWarning,
      );

  final NavSpeechPort port;
  final NavMuteStore store;
  final void Function(String) onWarning;
  final _queue = Queue<_Utterance>();
  _Utterance? _active;
  bool _running = false;
  bool _muted = false;
  bool _muteChanged = false;
  Future<bool>? _ready;
  Future<void> _writes = Future.value();
  Future<void> _stopping = Future.value();

  Future<void> get preferenceSaved => _writes;

  /// A tela pode aguardar antes de desenhar o botão de silêncio.
  Future<void> initialize() async {
    await (_ready ??= _initialize());
  }

  @override
  bool get muted => _muted;

  @override
  set muted(bool v) {
    _muteChanged = true;
    _muted = v;
    _writes = _writes.then((_) => store.write(v)).catchError((Object _) {
      onWarning('Não foi possível lembrar a escolha de voz.');
    });
    if (v) unawaited(stop());
  }

  Future<bool> _initialize() async {
    try {
      final saved = await store.read();
      if (!_muteChanged) _muted = saved;
      if (!await port.initializePortuguese()) {
        onWarning('Voz em português indisponível. Siga as instruções na tela.');
        return false;
      }
      return true;
    } catch (_) {
      onWarning('Voz indisponível. Siga as instruções na tela.');
      return false;
    }
  }

  @override
  Future<void> say(String text) =>
      sayWithPriority(text, NavVoicePriority.normal);

  @override
  Future<void> sayWithPriority(String text, NavVoicePriority priority) {
    if (text.trim().isEmpty || (_muteChanged && _muted)) return Future.value();
    final item = _Utterance(text.trim(), priority);
    final active = _active;
    if (active != null && priority.index > active.priority.index) {
      _queue.addFirst(item);
      unawaited(_cancelActive());
    } else {
      _queue.add(item);
    }
    if (!_running) unawaited(_pump());
    return item.done.future;
  }

  Future<void> _cancelActive() {
    final active = _active;
    _stopping = _stopping.then((_) async {
      try {
        await port.stop();
      } catch (_) {
        onWarning('Não foi possível encerrar a voz.');
      } finally {
        if (active != null && !active.cancelled.isCompleted) {
          active.cancelled.complete();
        }
      }
    });
    return _stopping;
  }

  Future<void> _pump() async {
    _running = true;
    try {
      final available = await (_ready ??= _initialize());
      while (_queue.isNotEmpty) {
        await _stopping;
        if (_queue.isEmpty) break;
        final item = _queue.removeFirst();
        if (available && !_muted) {
          _active = item;
          try {
            await Future.any([port.speak(item.text), item.cancelled.future]);
          } catch (_) {
            onWarning('Falha na voz. Siga as instruções na tela.');
            await _cancelActive();
          } finally {
            _active = null;
          }
        }
        item.finish();
      }
    } finally {
      _running = false;
    }
  }

  @override
  Future<void> stop() async {
    while (_queue.isNotEmpty) {
      _queue.removeFirst().finish();
    }
    await _cancelActive();
  }
}

import 'dart:async';
import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../../shared/theme/erp_mobile_theme.dart';

/// B-APP-TEMAS — onde fica o tema pessoal de cada usuário, no aparelho.
///
/// Uma chave por USUÁRIO autenticado, sem organização: o mesmo usuário mantém
/// o tema ao trocar de organização, e dois usuários no mesmo aparelho não
/// veem a escolha um do outro. O `sub` só compõe a chave local, codificado;
/// nunca aparece na tela, em log nem vai ao servidor (§2.8).

/// A chave antiga, de antes deste bloco: uma só por aparelho, sem dono.
const kLegacyThemeStorageKey = 'erp.app_theme_mode';

/// A chave do tema de [sub]: `erp.app_theme_mode.v2.<base64url(utf8(sub))>`,
/// sem preenchimento. A codificação é injetiva (não muda caixa nem troca
/// caracteres), então dois `sub` distintos nunca dividem a chave.
String themeStorageKey(String sub) {
  final trimmed = sub.trim();
  if (trimmed.isEmpty) {
    throw ArgumentError.value(sub, 'sub', 'O usuário não pode ser vazio.');
  }
  final encoded = base64Url.encode(utf8.encode(trimmed)).replaceAll('=', '');
  return 'erp.app_theme_mode.v2.$encoded';
}

/// O resultado da leitura: o tema e se a leitura falhou (o app abriu no Claro
/// porque não deu para ler, não porque não havia escolha).
class ThemeReadResult {
  const ThemeReadResult(this.mode, {this.readFailed = false});

  final AppThemeMode mode;
  final bool readFailed;
}

/// A guarda do tema. Sem usuário, a leitura devolve o Claro e a escrita não
/// grava (falha fechada: nunca lê nem grava a chave de outra pessoa).
abstract class ThemeModeStore {
  Future<ThemeReadResult> read(String? sub);

  /// Grava [mode] para [sub]. Devolve se ficou guardado no aparelho; se o
  /// aparelho recusar, a escolha vale só nesta sessão, para este usuário.
  Future<bool> write(String? sub, AppThemeMode mode);

  /// Abandona as esperas em curso (o app fechando a guarda). Quem esperava
  /// recebe o resultado de falha, e nenhum relógio fica pendurado.
  void cancelPending() {}
}

/// A lógica da guarda sobre um armazenamento de chave e valor: teto de tempo,
/// cópia em memória por chave v2 e a migração da chave antiga.
abstract class KeyValueThemeModeStore implements ThemeModeStore {
  KeyValueThemeModeStore({this.ioTimeout = const Duration(seconds: 3)});

  final Duration ioTimeout;

  /// A escolha que o aparelho recusou guardar, por chave v2 completa. Vale até
  /// fechar o app e só para o dono daquela chave.
  final Map<String, AppThemeMode> _sessionOnly = {};

  /// Os relógios do teto de tempo em curso, com quem espera por eles.
  final Map<Timer, Completer<void>> _pending = {};

  Future<String?> readRaw(String key);
  Future<void> writeRaw(String key, String value);
  Future<void> deleteRaw(String key);

  /// [io] com o teto [ioTimeout]: passado o teto (ou com [cancelPending]),
  /// falha com [TimeoutException].
  Future<T> _bounded<T>(Future<T> io) {
    final done = Completer<T>();
    final cancel = Completer<void>();
    late final Timer timer;
    void finish() {
      timer.cancel();
      _pending.remove(timer);
    }

    timer = Timer(ioTimeout, () {
      _pending.remove(timer);
      if (!done.isCompleted) {
        done.completeError(TimeoutException('guarda do tema', ioTimeout));
      }
    });
    _pending[timer] = cancel;
    cancel.future.then((_) {
      finish();
      if (!done.isCompleted) {
        done.completeError(TimeoutException('guarda do tema cancelada'));
      }
    });
    io.then(
      (value) {
        finish();
        if (!done.isCompleted) done.complete(value);
      },
      onError: (Object e, StackTrace st) {
        finish();
        if (!done.isCompleted) done.completeError(e, st);
      },
    );
    return done.future;
  }

  @override
  void cancelPending() {
    for (final cancel in List.of(_pending.values)) {
      if (!cancel.isCompleted) cancel.complete();
    }
  }

  static String? _owner(String? sub) {
    final trimmed = sub?.trim();
    if (trimmed == null || trimmed.isEmpty) return null;
    return trimmed;
  }

  @override
  Future<ThemeReadResult> read(String? sub) async {
    final owner = _owner(sub);
    if (owner == null) return const ThemeReadResult(AppThemeMode.light);
    final key = themeStorageKey(owner);
    final session = _sessionOnly[key];
    if (session != null) return ThemeReadResult(session);

    String? raw;
    try {
      raw = await _bounded(readRaw(key));
    } catch (_) {
      return const ThemeReadResult(AppThemeMode.light, readFailed: true);
    }
    if (raw != null && raw.isNotEmpty) {
      return ThemeReadResult(AppThemeModeLabel.fromKey(raw));
    }
    return _migrateLegacy(key);
  }

  /// A chave antiga não tem dono: o primeiro usuário cuja escrita v2 der certo
  /// a reivindica. Só então o valor é devolvido e a chave antiga é apagada.
  /// Se a escrita falhar, o legado fica onde está e este usuário abre no
  /// Claro, sem que o valor fique em memória para outra pessoa.
  Future<ThemeReadResult> _migrateLegacy(String key) async {
    String? legacy;
    try {
      legacy = await _bounded(readRaw(kLegacyThemeStorageKey));
    } catch (_) {
      return const ThemeReadResult(AppThemeMode.light, readFailed: true);
    }
    if (!AppThemeModeLabel.isKnownKey(legacy)) {
      return const ThemeReadResult(AppThemeMode.light);
    }
    final mode = AppThemeModeLabel.fromKey(legacy);
    try {
      await _bounded(writeRaw(key, mode.storageKey));
    } catch (_) {
      return const ThemeReadResult(AppThemeMode.light);
    }
    try {
      await _bounded(deleteRaw(kLegacyThemeStorageKey));
    } catch (_) {
      // A cópia v2 já está gravada; a chave antiga sobra, sem efeito.
    }
    return ThemeReadResult(mode);
  }

  @override
  Future<bool> write(String? sub, AppThemeMode mode) async {
    final owner = _owner(sub);
    if (owner == null) return false;
    final key = themeStorageKey(owner);
    try {
      await _bounded(writeRaw(key, mode.storageKey));
      _sessionOnly.remove(key);
      return true;
    } catch (_) {
      _sessionOnly[key] = mode;
      return false;
    }
  }
}

/// A guarda no armazenamento seguro do aparelho.
class SecureThemeModeStore extends KeyValueThemeModeStore {
  SecureThemeModeStore(this._storage, {super.ioTimeout});

  final FlutterSecureStorage _storage;

  @override
  Future<String?> readRaw(String key) => _storage.read(key: key);

  @override
  Future<void> writeRaw(String key, String value) =>
      _storage.write(key: key, value: value);

  @override
  Future<void> deleteRaw(String key) => _storage.delete(key: key);
}

/// A guarda em memória, para os testes: [values] é o texto cru por chave;
/// [failReads]/[failWrites] simulam o aparelho recusando.
class InMemoryThemeModeStore extends KeyValueThemeModeStore {
  InMemoryThemeModeStore([Map<String, String>? values])
    : values = values ?? {},
      super(ioTimeout: const Duration(milliseconds: 200));

  final Map<String, String> values;
  bool failReads = false;
  bool failWrites = false;

  @override
  Future<String?> readRaw(String key) async {
    if (failReads) throw StateError('leitura recusada');
    return values[key];
  }

  @override
  Future<void> writeRaw(String key, String value) async {
    if (failWrites) throw StateError('escrita recusada');
    values[key] = value;
  }

  @override
  Future<void> deleteRaw(String key) async {
    values.remove(key);
  }
}

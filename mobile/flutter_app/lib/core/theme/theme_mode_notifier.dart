import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../../features/authority/state/authority_auth_notifier.dart';
import '../../shared/theme/erp_mobile_theme.dart';
import '../sync/sync_providers.dart';
import 'theme_mode_store.dart';

/// B-APP-TEMAS — o tema pessoal de quem está logado.

/// Se a escolha ficou guardada no aparelho.
enum ThemePersistenceStatus { idle, saving, saved, sessionOnly }

/// O tema em uso e o que a tela do Perfil precisa dizer sobre ele.
class ThemePreferenceState {
  const ThemePreferenceState(
    this.mode,
    this.persistenceStatus, {
    this.readFailed = false,
  });

  final AppThemeMode mode;
  final ThemePersistenceStatus persistenceStatus;

  /// Não deu para ler a escolha guardada: o app abriu no Claro.
  final bool readFailed;
}

/// A guarda do tema (o armazenamento seguro; os testes trocam pela de memória).
/// O teto de tempo de cada leitura e escrita fica na guarda: um aparelho que
/// não responde abre no Claro, sem travar a abertura do app. Ao fechar, a
/// guarda abandona as esperas em curso.
final themeModeStoreProvider = Provider<ThemeModeStore>((ref) {
  final store = SecureThemeModeStore(const FlutterSecureStorage());
  ref.onDispose(store.cancelPending);
  return store;
});

class ThemeModeNotifier extends AsyncNotifier<ThemePreferenceState> {
  String? _sub;

  @override
  FutureOr<ThemePreferenceState> build() {
    // Trocar de usuário refaz a leitura: o estado do anterior é descartado
    // antes de o novo tema ser lido.
    // A autoridade não tem usuário do ERP: o dono do tema é a credencial.
    final authority = ref.watch(
      authorityAuthStateProvider.select(
        (v) => v.asData?.value.session?.credentialKey,
      ),
    );
    final sub =
        ref.watch(currentSyncUserIdProvider) ??
        (authority == null ? null : 'authority:$authority');
    _sub = sub;
    if (sub == null) {
      return const ThemePreferenceState(
        AppThemeMode.light,
        ThemePersistenceStatus.idle,
      );
    }
    return ref
        .read(themeModeStoreProvider)
        .read(sub)
        .then(
          (result) => ThemePreferenceState(
            result.mode,
            ThemePersistenceStatus.idle,
            readFailed: result.readFailed,
          ),
          onError: (Object _) => const ThemePreferenceState(
            AppThemeMode.light,
            ThemePersistenceStatus.idle,
            readFailed: true,
          ),
        );
  }

  /// Escolhe [mode]. O app muda na hora; a escolha fica "salvando" até o
  /// aparelho responder e termina "guardada" ou "só nesta sessão".
  Future<void> setMode(AppThemeMode mode) async {
    final sub = _sub;
    state = AsyncValue.data(
      ThemePreferenceState(mode, ThemePersistenceStatus.saving),
    );
    final saved = await ref.read(themeModeStoreProvider).write(sub, mode);
    if (!ref.mounted || _sub != sub) return;
    state = AsyncValue.data(
      ThemePreferenceState(
        mode,
        saved
            ? ThemePersistenceStatus.saved
            : ThemePersistenceStatus.sessionOnly,
      ),
    );
  }
}

final themeModeProvider =
    AsyncNotifierProvider<ThemeModeNotifier, ThemePreferenceState>(
      ThemeModeNotifier.new,
    );

/// O tema que o app desenha agora: o confirmado do usuário logado, ou o Claro
/// enquanto lê (nunca o tema de outra pessoa).
AppThemeMode themeModeOf(AsyncValue<ThemePreferenceState> value) =>
    value.asData?.value.mode ?? AppThemeMode.light;

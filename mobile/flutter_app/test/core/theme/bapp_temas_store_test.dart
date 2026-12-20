// B-APP-TEMAS — T-03: a guarda do tema pessoal (CA-03).
//
// A chave é por usuário autenticado (`sub`), injetiva, sem organização; o
// legado sem dono só é entregue depois que a escrita v2 der certo; a falha de
// escrita fica só na memória daquela chave; valor estranho abre no Claro.
import 'dart:async';

import 'package:erp_techsolutions_mobile/core/theme/theme_mode_store.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter_test/flutter_test.dart';

/// Uma guarda em memória que conta os acessos e pode segurar a escrita.
class _CountingStore extends InMemoryThemeModeStore {
  _CountingStore([super.values]);

  int reads = 0;
  int writes = 0;
  Completer<void>? holdWrites;

  @override
  Future<String?> readRaw(String key) {
    reads++;
    return super.readRaw(key);
  }

  @override
  Future<void> writeRaw(String key, String value) async {
    writes++;
    final hold = holdWrites;
    if (hold != null) await hold.future;
    return super.writeRaw(key, value);
  }
}

/// Uma guarda cujo aparelho nunca responde.
class _SilentStore extends KeyValueThemeModeStore {
  _SilentStore() : super(ioTimeout: const Duration(milliseconds: 300));

  @override
  Future<String?> readRaw(String key) => Completer<String?>().future;

  @override
  Future<void> writeRaw(String key, String value) => Completer<void>().future;

  @override
  Future<void> deleteRaw(String key) => Completer<void>().future;
}

void main() {
  group('T-03 · a chave é do usuário, injetiva', () {
    test(
      'User/A e user-a geram chaves distintas e guardam valores distintos',
      () async {
        expect(themeStorageKey('User/A'), isNot(themeStorageKey('user-a')));
        expect(themeStorageKey('User/A'), startsWith('erp.app_theme_mode.v2.'));

        final values = <String, String>{};
        await InMemoryThemeModeStore(values).write('User/A', AppThemeMode.dark);
        await InMemoryThemeModeStore(
          values,
        ).write('user-a', AppThemeMode.highContrast);

        final relida = InMemoryThemeModeStore(values);
        final a = (await relida.read('User/A')).mode;
        final b = (await relida.read('user-a')).mode;
        expect(
          [a, b],
          [AppThemeMode.dark, AppThemeMode.highContrast],
          reason: 'observado: User/A=$a, user-a=$b',
        );
      },
    );

    test(
      'dois usuários no mesmo aparelho não veem a escolha um do outro',
      () async {
        final store = InMemoryThemeModeStore();
        await store.write('u-1', AppThemeMode.dark);
        expect((await store.read('u-1')).mode, AppThemeMode.dark);
        expect((await store.read('u-2')).mode, AppThemeMode.light);
      },
    );

    test('o mesmo usuário conserva o tema ao trocar de organização', () async {
      // A chave não leva organização: a guarda relida (o app depois da troca)
      // devolve o mesmo tema para o mesmo sub.
      final values = <String, String>{};
      await InMemoryThemeModeStore(values).write('u-1', AppThemeMode.dark);
      expect(values.keys.single, themeStorageKey('u-1'));
      expect(
        (await InMemoryThemeModeStore(values).read('u-1')).mode,
        AppThemeMode.dark,
      );
    });

    test('sem usuário (nulo ou vazio) não lê nem grava', () async {
      final store = _CountingStore({kLegacyThemeStorageKey: 'dark'});
      for (final sub in [null, '', '   ']) {
        expect((await store.read(sub)).mode, AppThemeMode.light);
        expect(await store.write(sub, AppThemeMode.dark), isFalse);
      }
      expect(store.reads, 0);
      expect(store.writes, 0);
      expect(store.values, {kLegacyThemeStorageKey: 'dark'});
      expect(() => themeStorageKey('  '), throwsArgumentError);
    });
  });

  group('T-03 · a migração do legado', () {
    test(
      'o legado válido só aparece depois da escrita v2, e então é apagado',
      () async {
        final store = _CountingStore({kLegacyThemeStorageKey: 'dark'})
          ..holdWrites = Completer<void>();
        var resolved = false;
        final leitura = store.read('u-1').then((r) {
          resolved = true;
          return r;
        });
        await pumpEventQueue();
        expect(resolved, isFalse, reason: 'devolveu antes da escrita v2');
        expect(store.values[kLegacyThemeStorageKey], 'dark');

        store.holdWrites!.complete();
        final result = await leitura;
        expect(result.mode, AppThemeMode.dark);
        expect(store.values[themeStorageKey('u-1')], 'dark');
        expect(store.values.containsKey(kLegacyThemeStorageKey), isFalse);
      },
    );

    test('escrita v2 recusada: o legado fica, o usuário abre no Claro e o '
        'segundo usuário não o recebe da memória', () async {
      final store = InMemoryThemeModeStore({kLegacyThemeStorageKey: 'dark'})
        ..failWrites = true;
      expect((await store.read('u-1')).mode, AppThemeMode.light);
      expect(store.values, {kLegacyThemeStorageKey: 'dark'});
      expect((await store.read('u-2')).mode, AppThemeMode.light);
      expect(store.values, {kLegacyThemeStorageKey: 'dark'});
    });

    test(
      'system, vazio, corrompido e desconhecido abrem no Claro e não migram',
      () async {
        for (final raw in ['system', '', 'd@rk', 'sepia']) {
          final legado = InMemoryThemeModeStore({kLegacyThemeStorageKey: raw});
          expect(
            (await legado.read('u-1')).mode,
            AppThemeMode.light,
            reason: raw,
          );
          expect(
            legado.values.containsKey(themeStorageKey('u-1')),
            isFalse,
            reason: 'o legado "$raw" não migra',
          );
          final v2 = InMemoryThemeModeStore({themeStorageKey('u-1'): raw});
          expect((await v2.read('u-1')).mode, AppThemeMode.light, reason: raw);
        }
      },
    );
  });

  group('T-03 · a falha do aparelho', () {
    test('a escolha recusada vale só na memória daquela chave', () async {
      final store = InMemoryThemeModeStore()..failWrites = true;
      expect(await store.write('u-1', AppThemeMode.dark), isFalse);
      expect((await store.read('u-1')).mode, AppThemeMode.dark);
      expect((await store.read('u-2')).mode, AppThemeMode.light);
      expect(store.values, isEmpty);

      // Quando o aparelho volta a aceitar, a escolha fica guardada.
      store.failWrites = false;
      expect(await store.write('u-1', AppThemeMode.highContrast), isTrue);
      expect(store.values[themeStorageKey('u-1')], 'highContrast');
    });

    test('leitura recusada abre no Claro e diz que falhou', () async {
      final store = InMemoryThemeModeStore({themeStorageKey('u-1'): 'dark'})
        ..failReads = true;
      final result = await store.read('u-1');
      expect(result.mode, AppThemeMode.light);
      expect(result.readFailed, isTrue);
    });

    test('aparelho que não responde: Claro no teto de tempo, sem relógio '
        'pendente', () async {
      final store = _SilentStore();
      final result = await store.read('u-1');
      expect(result.mode, AppThemeMode.light);
      expect(result.readFailed, isTrue);
      expect(await store.write('u-1', AppThemeMode.dark), isFalse);
      // A escrita que não respondeu vale na memória daquela chave.
      expect((await store.read('u-1')).mode, AppThemeMode.dark);

      final pendente = _SilentStore().read('u-2');
      store.cancelPending();
      final outra = _SilentStore();
      final cancelada = outra.read('u-3');
      outra.cancelPending();
      expect((await cancelada).readFailed, isTrue);
      expect((await pendente).mode, AppThemeMode.light);
    });
  });
}

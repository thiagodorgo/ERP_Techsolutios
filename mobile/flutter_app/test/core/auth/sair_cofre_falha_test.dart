// P-APP-COFRE-FALHA-LOGOUT — o "Sair" vale mesmo quando o cofre do aparelho
// falha ao apagar: a pessoa sai agora e a sessão não volta ao reabrir.
import 'package:erp_techsolutions_mobile/core/auth/auth_repository.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_token_storage.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bsessao_renova_test.dart' hide main;

/// Um cofre em memória que falha ao apagar (e, se pedido, ao gravar).
class _Cofre implements FlutterSecureStorage {
  final valores = <String, String>{};
  int falhasAoApagar = 0;
  bool lancaAoGravar = false;

  @override
  dynamic noSuchMethod(Invocation chamada) {
    final chave = chamada.namedArguments[#key] as String?;
    switch (chamada.memberName) {
      case #read:
        return Future<String?>.value(valores[chave]);
      case #write:
        if (lancaAoGravar) return Future<void>.error(StateError('cofre'));
        valores[chave!] = chamada.namedArguments[#value] as String;
        return Future<void>.value();
      case #delete:
        if (falhasAoApagar > 0) {
          falhasAoApagar--;
          return Future<void>.error(StateError('cofre'));
        }
        valores.remove(chave);
        return Future<void>.value();
    }
    return super.noSuchMethod(chamada);
  }
}

class _NaoApaga extends ArmazenamentoInstavel {
  @override
  Future<void> clearSession() async => throw StateError('cofre');
}

void main() {
  test('uma falha passageira do cofre não deixa nada da sessão', () async {
    final cofre = _Cofre();
    final storage = SecureAuthTokenStorage(cofre);
    await storage.saveSession(sessaoGuardada(sessionNonce: 'n-1'));
    cofre.falhasAoApagar = 1;

    await storage.clearSession();

    expect(await storage.loadSession(), isNull);
    expect(cofre.valores, isEmpty);
  });

  test(
    'o cofre que nunca apaga fica sem os tokens: a sessão não volta',
    () async {
      final cofre = _Cofre();
      final storage = SecureAuthTokenStorage(cofre);
      await storage.saveSession(sessaoGuardada(sessionNonce: 'n-1'));
      cofre.falhasAoApagar = 1000;

      await storage.clearSession();

      expect(await storage.loadSession(), isNull);
      expect(cofre.valores.values.where((v) => v.isNotEmpty), isEmpty);
    },
  );

  test('o cofre que não apaga nem grava avisa quem chamou', () async {
    final cofre = _Cofre();
    final storage = SecureAuthTokenStorage(cofre);
    await storage.saveSession(sessaoGuardada());
    cofre
      ..falhasAoApagar = 1000
      ..lancaAoGravar = true;

    await expectLater(storage.clearSession(), throwsStateError);
  });

  test(
    '"Sair" com o cofre parado: sai agora, avisa e o servidor revoga',
    () async {
      final terreno = Terreno();
      await terreno.start();
      addTearDown(terreno.stop);
      final app = Aparelho(terreno, storage: _NaoApaga());
      addTearDown(app.fechar);
      await app.storage.saveSession(sessaoGuardada());
      await app.storage.saveBootstrapJson('{}');
      await app.abrir();

      await app.notifier.logout();

      expect(app.estado?.status, AuthStatus.unauthenticated);
      expect(app.estado?.safeError, kLogoutStorageMessage);
      expect(await app.storage.loadBootstrapJson(), isNull);
      expect(terreno.corposSair, hasLength(1));
      expect(app.reportes, ['StateError']);
    },
  );
}

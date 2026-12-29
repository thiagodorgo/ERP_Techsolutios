// B-APP-AUTORIDADE-MAPA — capturas do Início e do pedido nos 3 temas e estados.
// Não é golden: grava PNG fora do repositório em `ERP_CAPTURAS_DIR`; sem a
// variável, o teste é pulado. O mapa é um esboço de teste: o desenho de verdade
// só aparece no aparelho.
import 'package:erp_techsolutions_mobile/features/authority/data/authority_position_source.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_position.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_home_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_request_removal_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../features/authority/b_app_autoridade_b2_telas_support.dart'
    show sessao;
import '../features/authority/b_app_autoridade_mapa_support.dart';
import 'captura_helper.dart';

ThemeData _comFonte(ThemeData base) {
  ButtonStyle fonte(ButtonStyle? s) => (s ?? const ButtonStyle()).copyWith(
    textStyle: WidgetStatePropertyAll(
      (s?.textStyle?.resolve(const {}) ?? const TextStyle()).copyWith(
        fontFamily: 'Roboto',
      ),
    ),
  );
  return base.copyWith(
    filledButtonTheme: FilledButtonThemeData(
      style: fonte(base.filledButtonTheme.style),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: fonte(base.outlinedButtonTheme.style),
    ),
  );
}

Gps _sem(AuthorityPositionProblem motivo) =>
    Gps(AuthorityPositionReading.no(motivo));

void main() {
  final skip = capturasDir == null
      ? 'sem ERP_CAPTURAS_DIR: captura só sob pedido, fora do repositório'
      : null;
  final temas = {
    'claro': ErpMobileTheme.light,
    'escuro': ErpMobileTheme.dark,
    'alto-contraste': ErpMobileTheme.highContrast,
  };

  setUpAll(() async {
    if (skip != null) return;
    await loadRoboto();
    await loadMaterialIcons();
  });

  for (final MapEntry(key: nome, value: tema) in temas.entries) {
    final estados = <String, Mundo Function()>{
      'normal': () => Mundo(tema: _comFonte(tema())),
      'sem-internet': () => Mundo(tema: _comFonte(tema()), offline: true),
      'localizacao-desligada': () => Mundo(
        tema: _comFonte(tema()),
        gps: _sem(AuthorityPositionProblem.serviceOff),
      ),
      'localizacao-negada': () => Mundo(
        tema: _comFonte(tema()),
        gps: _sem(AuthorityPositionProblem.denied),
      ),
      'aviso-pendente': () => Mundo(tema: _comFonte(tema()), aviso: true),
    };
    for (final MapEntry(key: estado, value: mundo) in estados.entries) {
      testWidgets('inicio-$estado-$nome', skip: skip != null, (t) async {
        fixarTela(t, const Size(390, 780));
        await t.pumpWidget(
          mundo().app(AuthorityHomeScreen(session: sessao('a'))),
        );
        await t.pumpAndSettle();
        await capturar(t, 'inicio-$estado-$nome');
      });
    }

    testWidgets('inicio-mapa-nao-carregou-$nome', skip: skip != null, (
      t,
    ) async {
      fixarTela(t, const Size(390, 780));
      final m = Mundo(tema: _comFonte(tema()));
      await t.pumpWidget(m.app(AuthorityHomeScreen(session: sessao('a'))));
      await t.pumpAndSettle();
      m.mapa.ultimo!.onFailed();
      await t.pumpAndSettle();
      await capturar(t, 'inicio-mapa-nao-carregou-$nome');
    });

    testWidgets('pedir-preenchido-$nome', skip: skip != null, (t) async {
      fixarTela(t, const Size(390, 900));
      await t.pumpWidget(
        Mundo(
          tema: _comFonte(tema()),
        ).app(const AuthorityRequestRemovalScreen()),
      );
      await t.pumpAndSettle();
      await capturar(t, 'pedir-preenchido-$nome');
    });
  }
}

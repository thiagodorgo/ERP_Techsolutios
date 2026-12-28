import 'dart:async';

import 'package:erp_techsolutions_mobile/features/authority/domain/authority_pow.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test(
    'o desafio em fatias acha a mesma resposta e deixa a tela respirar',
    () async {
      final ticks = <int>[];
      var reads = 0;
      final heartbeat = Timer.periodic(Duration.zero, (_) => ticks.add(reads));
      addTearDown(heartbeat.cancel);
      for (final difficulty in [1, 2, 3]) {
        final expected = authoritySolveChallenge('sal', difficulty)!;
        final result = await authoritySolveChallengeSliced(
          'sal',
          difficulty,
          elapsed: () => Duration(milliseconds: reads++),
        );
        expect(result, expected);
      }
      expect(ticks.toSet().length, greaterThan(1));
    },
  );

  test('o relógio encerra o trabalho ao chegar a 90 segundos', () async {
    var reads = 0;
    expect(
      await authoritySolveChallengeSliced(
        'sal',
        3,
        elapsed: () =>
            reads++ == 0 ? Duration.zero : const Duration(seconds: 90),
      ),
      isNull,
    );
  });
}

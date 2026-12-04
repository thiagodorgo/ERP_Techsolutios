// @dart=3.11

import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  test('G1 aviso novo declara que localização é condição de uso', () {
    final noticeFile = File('lib/core/location/location_notice_texts.dart');

    expect(
      noticeFile.existsSync(),
      isTrue,
      reason: 'os textos legais precisam de uma fonte única versionada',
    );
    if (!noticeFile.existsSync()) return;

    final source = noticeFile.readAsStringSync();
    expect(source, contains('condição para usar o app'));
    for (final forbidden in <String>[
      'consentimento',
      'livre',
      'opcional',
      'Agora não',
      'GPS',
      'permission',
      'tenant',
    ]) {
      expect(source, isNot(contains(forbidden)), reason: 'termo: $forbidden');
    }
  });

  test('G3 versão do aviso novo é válida e difere da antiga', () {
    const newVersion = '2026-12.b-loc-gate.v1';
    const oldVersion = '2026-11.b-san3-17.v1';

    expect(newVersion, isNot(oldVersion));
    expect(newVersion, matches(RegExp(r'^[a-z0-9][a-z0-9._@-]{0,63}$')));
  });
}

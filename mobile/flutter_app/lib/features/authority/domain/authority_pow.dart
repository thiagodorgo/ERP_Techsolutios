import 'dart:convert';

import 'package:crypto/crypto.dart';

/// Espelho do PORTAL: `powDigest` = sha256("salt:solution") em hexadecimal.
String authorityPowDigest(String salt, String solution) =>
    sha256.convert(utf8.encode('$salt:$solution')).toString();

/// Espelho do `hasLeadingZeroNibbles` do portal: conta NIBBLES hex (caracteres
/// '0'), não bytes.
bool authorityHasLeadingZeroNibbles(String digestHex, int difficulty) {
  if (difficulty <= 0) return true;
  if (digestHex.length < difficulty) return false;
  for (var i = 0; i < difficulty; i++) {
    if (digestHex.codeUnitAt(i) != 0x30) return false;
  }
  return true;
}

/// Solver do cliente com a mesma semântica do servidor. Devolve a solução
/// mínima que satisfaz a dificuldade, ou `null` se estourou o teto de iterações.
String? authoritySolveChallenge(
  String salt,
  int difficulty, {
  int maxIterations = 5000000,
}) {
  for (var i = 0; i < maxIterations; i++) {
    final candidate = i.toString();
    if (authorityHasLeadingZeroNibbles(
      authorityPowDigest(salt, candidate),
      difficulty,
    )) {
      return candidate;
    }
  }
  return null;
}

/// Percorre os mesmos candidatos do app entregando o controle entre fatias.
Future<String?> authoritySolveChallengeSliced(
  String salt,
  int difficulty, {
  int maxIterations = 5000000,
  Duration Function()? elapsed,
}) async {
  final stopwatch = Stopwatch()..start();
  final clock = elapsed ?? () => stopwatch.elapsed;
  const slice = Duration(milliseconds: 12);
  const limit = Duration(seconds: 90);
  var sliceEnd = clock() + slice;
  for (var i = 0; i < maxIterations; i++) {
    final now = clock();
    if (now >= limit) return null;
    if (now >= sliceEnd) {
      await Future<void>.delayed(Duration.zero);
      final resumed = clock();
      if (resumed >= limit) return null;
      sliceEnd = resumed + slice;
    }
    final candidate = i.toString();
    if (authorityHasLeadingZeroNibbles(
      authorityPowDigest(salt, candidate),
      difficulty,
    )) {
      return candidate;
    }
  }
  return null;
}

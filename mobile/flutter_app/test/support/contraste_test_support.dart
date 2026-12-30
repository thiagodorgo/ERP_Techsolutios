import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';

double contraste(Color a, Color b) {
  final (la, lb) = (a.computeLuminance(), b.computeLuminance());
  return (math.max(la, lb) + 0.05) / (math.min(la, lb) + 0.05);
}

/// O fundo opaco mais próximo por trás de [elemento].
Color _fundo(Element elemento) {
  Color? cor;
  elemento.visitAncestorElements((pai) {
    final w = pai.widget;
    final Color? c = switch (w) {
      Material(:final color, :final type)
          when type != MaterialType.transparency =>
        color ?? (type == MaterialType.canvas ? null : color),
      ColoredBox(:final color) => color,
      DecoratedBox(decoration: BoxDecoration(:final color)) => color,
      _ => null,
    };
    if (c == null || c.a < 1) return true;
    cor = c;
    return false;
  });
  return cor!;
}

/// O que não se lê dentro de [area]: texto abaixo de 4,5:1 e ícone abaixo de
/// 3:1 contra o fundo em que está.
List<String> ilegiveis(WidgetTester tester, Finder area) {
  final achados = <String>[];
  final letras = find.descendant(
    of: area,
    matching: find.byType(RichText),
    matchRoot: true,
  );
  expect(letras, findsWidgets);
  for (final e in letras.evaluate()) {
    final paragrafo = e.renderObject! as RenderParagraph;
    final span = paragrafo.text as TextSpan;
    final texto = span.toPlainText();
    if (texto.trim().isEmpty) continue;
    final frente = span.style?.color;
    if (frente == null) continue;
    final icone = e.findAncestorWidgetOfExactType<Icon>() != null;
    final razao = contraste(frente, _fundo(e));
    if (razao < (icone ? 3 : 4.5)) {
      achados.add('${icone ? 'ícone' : texto}: ${razao.toStringAsFixed(1)}');
    }
  }
  return achados;
}

import 'dart:ui' show PointMode;

import 'package:flutter/material.dart';

import '../domain/signature_strokes.dart';

/// Controlador dos traços de uma assinatura em captura.
class SignaturePadController extends ChangeNotifier {
  SignaturePadController({String? initial})
    : _strokes = initial == null
          ? <List<Offset>>[]
          : SignatureStrokes.decode(
              initial,
            ).map((s) => List<Offset>.from(s)).toList();

  final List<List<Offset>> _strokes;

  List<List<Offset>> get strokes =>
      _strokes.map((s) => List<Offset>.unmodifiable(s)).toList();

  bool get isEmpty => _strokes.every((s) => s.isEmpty);
  bool get isNotEmpty => !isEmpty;

  void startStroke(Offset point) {
    _strokes.add(<Offset>[point]);
    notifyListeners();
  }

  void extendStroke(Offset point) {
    if (_strokes.isEmpty) {
      _strokes.add(<Offset>[point]);
    } else {
      _strokes.last.add(point);
    }
    notifyListeners();
  }

  void clear() {
    _strokes.clear();
    notifyListeners();
  }

  String encode() => SignatureStrokes.encode(_strokes);
}

/// Canvas de assinatura — desenho a dedo. Somente leitura quando [readOnly].
class SignaturePad extends StatelessWidget {
  const SignaturePad({
    required this.controller,
    this.height = 180,
    this.readOnly = false,
    this.onStrokeEnd,
    super.key,
  });

  final SignaturePadController controller;
  final double height;
  final bool readOnly;
  final VoidCallback? onStrokeEnd;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final canvas = AnimatedBuilder(
      animation: controller,
      builder: (context, _) => CustomPaint(
        painter: _SignaturePainter(
          strokes: controller.strokes,
          color: scheme.onSurface,
        ),
        size: Size.infinite,
      ),
    );

    return Container(
      height: height,
      decoration: BoxDecoration(
        color: scheme.surfaceContainerLowest,
        border: Border.all(color: scheme.outlineVariant),
        borderRadius: BorderRadius.circular(8),
      ),
      clipBehavior: Clip.antiAlias,
      child: readOnly
          ? canvas
          : GestureDetector(
              onPanStart: (d) => controller.startStroke(d.localPosition),
              onPanUpdate: (d) => controller.extendStroke(d.localPosition),
              onPanEnd: (_) => onStrokeEnd?.call(),
              onPanCancel: onStrokeEnd,
              child: canvas,
            ),
    );
  }
}

class _SignaturePainter extends CustomPainter {
  _SignaturePainter({required this.strokes, required this.color});

  final List<List<Offset>> strokes;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = color
      ..strokeWidth = 2.5
      ..strokeCap = StrokeCap.round
      ..style = PaintingStyle.stroke;
    for (final stroke in strokes) {
      if (stroke.length == 1) {
        canvas.drawPoints(PointMode.points, stroke, paint);
      } else {
        for (var i = 0; i < stroke.length - 1; i++) {
          canvas.drawLine(stroke[i], stroke[i + 1], paint);
        }
      }
    }
  }

  @override
  bool shouldRepaint(_SignaturePainter old) => true;
}

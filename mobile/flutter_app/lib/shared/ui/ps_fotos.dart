import 'dart:async';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';

import '../theme/ps_cores.dart';
import '../theme/ps_medidas.dart';
import 'ps_componentes.dart';
import '../theme/ps_letra.dart';

/// Por que uma foto do servidor não veio.
enum PsPhotoFailure {
  /// O servidor recusou (sessão, permissão ou atribuição): nada fica na tela.
  denied,
  offline,
  failed,
}

class PsPhotoError implements Exception {
  const PsPhotoError(this.failure);

  final PsPhotoFailure failure;

  @override
  String toString() => 'PsPhotoError(${failure.name})';
}

PsPhotoError psPhotoErrorFrom(DioException error) =>
    PsPhotoError(switch (error.response?.statusCode) {
      401 || 403 || 404 => PsPhotoFailure.denied,
      null
          when error.type == DioExceptionType.connectionError ||
              error.type == DioExceptionType.connectionTimeout ||
              error.type == DioExceptionType.receiveTimeout =>
        PsPhotoFailure.offline,
      _ => PsPhotoFailure.failed,
    });

/// Uma foto em miniatura. Com [onTap] ela abre; com [onRemove] ela sai.
class PsPhotoThumb extends StatelessWidget {
  const PsPhotoThumb({
    required this.bytes,
    required this.label,
    this.onTap,
    this.onRemove,
    super.key,
  });

  static const double lado = 96;

  final Uint8List bytes;
  final String label;
  final VoidCallback? onTap;
  final VoidCallback? onRemove;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final image = Container(
      width: lado,
      height: lado,
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        color: c.superficie2,
        borderRadius: BorderRadius.circular(PsMedidas.cantoBotao),
        border: Border.all(color: c.borda, width: c.larguraBorda),
      ),
      child: Image.memory(
        bytes,
        fit: BoxFit.cover,
        cacheWidth: 288,
        gaplessPlayback: true,
        errorBuilder: (_, _, _) =>
            Icon(Icons.image_outlined, color: c.textoMudo),
      ),
    );
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        onTap == null
            ? Semantics(image: true, label: label, child: image)
            : PsTouchSurface(onTap: onTap, semanticsLabel: label, child: image),
        if (onRemove != null)
          TextButton(
            onPressed: onRemove,
            style: TextButton.styleFrom(
              minimumSize: const Size(lado, PsMedidas.toqueMinimo),
              foregroundColor: c.texto,
            ),
            child: Text('Remover', semanticsLabel: 'Remover: $label'),
          ),
      ],
    );
  }
}

/// Uma foto lida do servidor.
typedef PsPhoto = ({String ref, Uint8List bytes});

/// As fotos de um registro, lidas só quando a tela pede. Os bytes vivem só
/// aqui: saindo da tela (ou trocando a chave), somem. Cada abertura pede a foto
/// de novo ao servidor, que confere o acesso outra vez.
class PsPhotoGallery extends StatefulWidget {
  const PsPhotoGallery({
    required this.load,
    required this.fetch,
    required this.thumb,
    required this.emptyMessage,
    required this.deniedMessage,
    super.key,
  });

  final Future<List<String>> Function() load;
  final Future<Uint8List> Function(String ref) fetch;
  final Widget Function(PsPhoto photo, int number) thumb;
  final String emptyMessage;
  final String deniedMessage;

  @override
  State<PsPhotoGallery> createState() => PsPhotoGalleryState();
}

class PsPhotoGalleryState extends State<PsPhotoGallery> {
  List<PsPhoto>? _photos;
  PsPhotoFailure? _failure;
  String? _openFailed;
  bool _opening = false;
  DialogRoute<void>? _viewer;
  NavigatorState? _navigator;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void dispose() {
    final route = _viewer;
    final navigator = _navigator;
    if (route != null && navigator != null) {
      // A foto aberta não sobrevive a quem a pediu.
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (route.isActive) navigator.removeRoute(route);
      });
    }
    super.dispose();
  }

  static PsPhotoFailure _failureOf(Object error) =>
      error is PsPhotoError ? error.failure : PsPhotoFailure.failed;

  Future<void> _load() async {
    setState(() {
      _photos = null;
      _failure = null;
      _openFailed = null;
    });
    try {
      final photos = <PsPhoto>[];
      for (final ref in await widget.load()) {
        if (!mounted) return;
        photos.add((ref: ref, bytes: await widget.fetch(ref)));
      }
      if (mounted) setState(() => _photos = photos);
    } catch (error) {
      if (mounted) setState(() => _failure = _failureOf(error));
    }
  }

  Future<void> open(PsPhoto photo) async {
    if (_opening) return;
    _opening = true;
    setState(() => _openFailed = null);
    try {
      final bytes = await widget.fetch(photo.ref);
      if (!mounted) return;
      _navigator = Navigator.of(context, rootNavigator: true);
      final route = DialogRoute<void>(
        context: context,
        builder: (dialog) => _PhotoViewer(bytes: bytes),
      );
      _viewer = route;
      await _navigator!.push(route);
      _viewer = null;
    } catch (error) {
      if (!mounted) return;
      final failure = _failureOf(error);
      setState(() {
        if (failure == PsPhotoFailure.denied) {
          _photos = null;
          _failure = failure;
        } else {
          _openFailed = failure == PsPhotoFailure.offline
              ? 'Sem internet. Tente abrir de novo quando a conexão voltar.'
              : 'Não foi possível abrir a foto. Tente de novo.';
        }
      });
    } finally {
      _opening = false;
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final text = TextStyle(fontSize: PsLetra.rotulo, color: c.textoMudo);
    if (_failure case final failure?) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(switch (failure) {
            PsPhotoFailure.denied => widget.deniedMessage,
            PsPhotoFailure.offline =>
              'Sem internet. As fotos aparecem quando a conexão voltar.',
            PsPhotoFailure.failed => 'Não foi possível carregar as fotos.',
          }, style: text),
          if (failure != PsPhotoFailure.denied) ...[
            const SizedBox(height: 8),
            PsSecondaryButton(
              label: 'Tentar de novo',
              icon: Icons.refresh,
              onPressed: () => unawaited(_load()),
            ),
          ],
        ],
      );
    }
    final photos = _photos;
    if (photos == null) return const PsSkeleton(rows: 1, rowHeight: 96);
    if (photos.isEmpty) return Text(widget.emptyMessage, style: text);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: Row(
            spacing: 8,
            children: [
              for (final (index, photo) in photos.indexed)
                widget.thumb(photo, index + 1),
            ],
          ),
        ),
        if (_openFailed != null) ...[
          const SizedBox(height: 8),
          Text(_openFailed!, style: text),
        ],
      ],
    );
  }
}

class _PhotoViewer extends StatelessWidget {
  const _PhotoViewer({required this.bytes});

  final Uint8List bytes;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return Dialog(
      backgroundColor: c.superficie,
      insetPadding: const EdgeInsets.all(PsMedidas.margemTela),
      child: Padding(
        padding: const EdgeInsets.all(PsMedidas.espaco12),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Flexible(
              child: InteractiveViewer(
                child: Image.memory(
                  bytes,
                  semanticLabel: 'Foto aberta',
                  errorBuilder: (_, _, _) => Padding(
                    padding: const EdgeInsets.all(PsMedidas.espaco24),
                    child: Text(
                      'Não foi possível mostrar esta foto.',
                      style: TextStyle(color: c.texto),
                    ),
                  ),
                ),
              ),
            ),
            const SizedBox(height: 8),
            PsSecondaryButton(
              label: 'Fechar',
              icon: Icons.close,
              onPressed: () => Navigator.of(context).pop(),
            ),
          ],
        ),
      ),
    );
  }
}

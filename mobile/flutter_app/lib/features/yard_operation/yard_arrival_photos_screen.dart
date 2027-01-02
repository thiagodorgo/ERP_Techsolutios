import 'package:flutter/material.dart';
import '../../shared/ui/pending_work.dart';
import 'package:flutter/foundation.dart' show SynchronousFuture;
import 'package:flutter/rendering.dart' show ScrollCacheExtent;
import 'dart:typed_data';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';

import '../../core/evidence/evidence_picker.dart';
import '../../core/network/connectivity_repository.dart';
import '../../shared/theme/ps_cores.dart';
import '../checklists/domain/yard_entry_photo.dart';
import 'yard_operation_access.dart';
import 'yard_operation_backend.dart';
import 'yard_pending_count.dart' show yardSentSignalProvider;

class YardArrivalPhotosScreen extends ConsumerStatefulWidget {
  const YardArrivalPhotosScreen({
    required this.processId,
    required this.backend,
    super.key,
  });
  final String processId;
  final YardOperationBackend backend;
  @override
  ConsumerState<YardArrivalPhotosScreen> createState() =>
      _YardArrivalPhotosScreenState();
}

class _YardArrivalPhotosScreenState
    extends ConsumerState<YardArrivalPhotosScreen>
    with PendingWorkState<YardArrivalPhotosScreen> {
  @override
  bool get hasPendingWork => _busy || _pending.isNotEmpty;

  late Future<YardArrivalPhotos> _photos = _load();
  final _pending = <String, ({String id, EvidencePickerResult photo})>{};
  bool _busy = false;
  String? _error;
  bool get _online => ref.read(networkStatusProvider) == NetworkStatus.online;
  bool get _allowed => mounted && ref.read(yardOperationAccessProvider).enabled;

  Future<YardArrivalPhotos> _load() =>
      widget.backend.arrivalPhotos(widget.processId, online: _online);

  /// O envio terminou: as fotos na tela só saem quando a nova situação chega.
  Future<void> _refresh() async {
    final before = _photos;
    try {
      final next = SynchronousFuture(await _load());
      if (mounted && identical(before, _photos)) {
        setState(() {
          _photos = next;
        });
      }
    } catch (_) {
      // Sem resposta: continua o que já estava na tela.
    }
  }

  Future<void> _pick(YardPhotoRequirement slot) async {
    if (!_allowed || _busy || (widget.backend.onlineOnly && !_online)) return;
    if (_pending.containsKey(slot.position)) {
      await _send(slot.position);
      return;
    }
    final source = await showEvidenceSourcePicker(context);
    if (source == null || !_allowed) return;
    try {
      final photo = await ref.read(evidencePickerProvider).pickImage(source);
      if (photo == null || !_allowed) return;
      setState(
        () => _pending[slot.position] = (id: const Uuid().v4(), photo: photo),
      );
      await _send(slot.position);
    } catch (_) {
      if (mounted) {
        setState(
          () => _error = 'Não foi possível capturar a foto. Tente novamente.',
        );
      }
    }
  }

  Future<void> _send(String position) async {
    if (!_allowed || _busy || (widget.backend.onlineOnly && !_online)) return;
    final pending = _pending[position];
    if (pending == null) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final status = await widget.backend.saveArrivalPhoto(
        processId: widget.processId,
        position: position,
        clientActionId: pending.id,
        picked: pending.photo,
      );
      if (!_allowed) return;
      if (status != 'stored' && status != 'queued') {
        throw StateError('Foto não confirmada.');
      }
      setState(() {
        _pending.remove(position);
        _photos = _load();
        _photos.ignore();
      });
    } catch (_) {
      if (mounted) {
        setState(
          () => _error = 'Não enviada · continua nesta tela. Tente novamente.',
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _gallery(YardArrivalPhotos plan) {
    final photos = <YardArrivalPhoto>[
      ...plan.photos,
      for (final entry in _pending.entries)
        YardArrivalPhoto(
          position: entry.key,
          status: 'Não enviada',
          bytes: entry.value.photo.bytes,
        ),
    ];
    return SizedBox(
      height: 180,
      child: ListView.builder(
        scrollCacheExtent: const ScrollCacheExtent.pixels(0),
        scrollDirection: Axis.horizontal,
        itemCount: photos.length,
        itemBuilder: (context, index) {
          final photo = photos[index];
          return SizedBox(
            width: 160,
            child: Card(
              child: Column(
                children: [
                  Expanded(
                    child: photo.bytes != null
                        ? Image.memory(photo.bytes!, fit: BoxFit.contain)
                        : photo.serverId != null
                        ? _StoredArrivalPhoto(
                            key: ValueKey(
                              '${widget.processId}:${photo.serverId}',
                            ),
                            load: () => widget.backend.loadArrivalPhoto(
                              widget.processId,
                              photo.serverId!,
                            ),
                          )
                        : const Text('Foto indisponível'),
                  ),
                  Text(
                    plan.requirements
                            .where((r) => r.position == photo.position)
                            .firstOrNull
                            ?.label ??
                        'Foto da chegada',
                  ),
                  Text(photo.status),
                ],
              ),
            ),
          );
        },
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final access = ref.watch(yardOperationAccessProvider);
    final online = ref.watch(networkStatusProvider) == NetworkStatus.online;
    ref.listen(yardSentSignalProvider, (_, _) => _refresh());
    if (!access.enabled) {
      return const Scaffold(
        body: Center(child: Text('Sem acesso à operação do pátio.')),
      );
    }
    return protectPendingWork(
      Scaffold(
        appBar: AppBar(title: const Text('Fotos da chegada')),
        body: SafeArea(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (!online)
                Padding(
                  padding: const EdgeInsets.all(16),
                  child: Text(
                    widget.backend.onlineOnly
                        ? 'Sem internet · nada é salvo aqui'
                        : 'Sem internet · as fotos ficam no aparelho',
                  ),
                ),
              if (_error != null)
                Padding(
                  padding: const EdgeInsets.all(16),
                  child: Text(
                    _error!,
                    style: TextStyle(color: context.psCores.erro),
                  ),
                ),
              if (_busy) const LinearProgressIndicator(),
              Expanded(
                child: FutureBuilder<YardArrivalPhotos>(
                  future: _photos,
                  builder: (context, snapshot) {
                    if (snapshot.connectionState != ConnectionState.done) {
                      return const Center(child: CircularProgressIndicator());
                    }
                    if (snapshot.hasError) {
                      return Center(
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            const Text(
                              'Não foi possível carregar as posições das fotos.',
                            ),
                            TextButton(
                              onPressed: () => setState(() {
                                _photos = _load();
                                _photos.ignore();
                              }),
                              child: const Text('Tentar novamente'),
                            ),
                          ],
                        ),
                      );
                    }
                    final plan = snapshot.requireData;
                    if (plan.requirements.isEmpty) {
                      return const Center(
                        child: Text('Sem fotos obrigatórias'),
                      );
                    }
                    return ListView(
                      padding: const EdgeInsets.all(16),
                      children: [
                        if (plan.photos.isNotEmpty || _pending.isNotEmpty)
                          _gallery(plan),
                        for (final slot in plan.requirements)
                          Padding(
                            padding: const EdgeInsets.symmetric(vertical: 8),
                            child: OutlinedButton.icon(
                              onPressed:
                                  _busy ||
                                      (widget.backend.onlineOnly && !online)
                                  ? null
                                  : () => _pick(slot),
                              style: OutlinedButton.styleFrom(
                                minimumSize: const Size.fromHeight(48),
                              ),
                              icon: const Icon(Icons.add_a_photo_outlined),
                              label: Text(
                                _pending.containsKey(slot.position)
                                    ? 'Tentar enviar · ${slot.label}'
                                    : plan.photos.any(
                                        (photo) =>
                                            photo.position == slot.position &&
                                            photo.status == 'Enviada',
                                      )
                                    ? '${slot.label}\nEnviada · trocar'
                                    : '${slot.label}${slot.required ? ' · obrigatória' : ''}${slot.howTo.isEmpty ? '' : '\n${slot.howTo}'}',
                                textAlign: TextAlign.center,
                              ),
                            ),
                          ),
                      ],
                    );
                  },
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _StoredArrivalPhoto extends StatefulWidget {
  const _StoredArrivalPhoto({required this.load, super.key});
  final Future<Uint8List> Function() load;
  @override
  State<_StoredArrivalPhoto> createState() => _StoredArrivalPhotoState();
}

class _StoredArrivalPhotoState extends State<_StoredArrivalPhoto> {
  late final _image = widget.load();
  @override
  Widget build(BuildContext context) => FutureBuilder<Uint8List>(
    future: _image,
    builder: (context, snapshot) {
      if (snapshot.connectionState != ConnectionState.done) {
        return const Center(child: CircularProgressIndicator(strokeWidth: 2));
      }
      if (snapshot.hasError || !snapshot.hasData) {
        return const Icon(
          Icons.broken_image_outlined,
          semanticLabel:
              'Não foi possível carregar a foto. Atualize para tentar novamente.',
        );
      }
      return Image.memory(
        snapshot.requireData,
        fit: BoxFit.contain,
        errorBuilder: (_, _, _) => const Icon(Icons.broken_image_outlined),
      );
    },
  );
}

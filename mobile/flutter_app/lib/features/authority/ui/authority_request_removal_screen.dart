import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/network/connectivity_repository.dart';
import '../../../core/permissions/mobile_gates.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_medidas.dart';
import '../../../shared/ui/ps_componentes.dart';
import '../domain/authority_removal.dart';
import '../state/authority_auth_notifier.dart';
import '../state/authority_removals_controller.dart';
import 'authority_layout.dart';
import 'authority_requests_list.dart';

/// "Pedir remoção" (maquete). O pedido nunca é recusado por falta de dado: a
/// tela mostra o que falta e deixa enviar.
class AuthorityRequestRemovalScreen extends ConsumerStatefulWidget {
  const AuthorityRequestRemovalScreen({super.key});

  @override
  ConsumerState<AuthorityRequestRemovalScreen> createState() =>
      _AuthorityRequestRemovalScreenState();
}

class _AuthorityRequestRemovalScreenState
    extends ConsumerState<AuthorityRequestRemovalScreen> {
  final _plate = TextEditingController();
  final _location = TextEditingController();
  final _reason = TextEditingController();

  /// A gravação em curso (um toque, um pedido).
  bool _saving = false;

  /// O pedido gravado agora, com o que foi escrito.
  ({String id, AuthorityRemovalDraft draft})? _done;

  AuthorityRemovalDraft get _draft => AuthorityRemovalDraft(
    plate: _plate.text,
    location: _location.text,
    reason: _reason.text,
  );

  @override
  void dispose() {
    _plate.dispose();
    _location.dispose();
    _reason.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_saving) return;
    final draft = _draft;
    setState(() => _saving = true);
    final id = await ref.read(authorityRemovalsProvider.notifier).submit(draft);
    if (!mounted) return;
    setState(() {
      _saving = false;
      if (id == null) return;
      _done = (id: id, draft: draft);
      _plate.clear();
      _location.clear();
      _reason.clear();
    });
  }

  @override
  Widget build(BuildContext context) {
    final session = ref.watch(
      authorityAuthStateProvider.select((v) => v.asData?.value.session),
    );
    final allowed =
        session != null &&
        AuthorityMobileGates.pedirRemocao.permite(session.capabilities);
    return AuthorityScaffold(
      title: 'Pedir remoção',
      destination: AuthorityDestination.request,
      child: allowed
          ? (_done == null ? _form(context) : _result(context))
          : const SingleChildScrollView(
              child: PsEmptyState(
                icon: Icons.lock_outline,
                title: 'Acesso não permitido',
                message:
                    'Sua credencial não pode pedir remoção. Fale com o pátio.',
              ),
            ),
    );
  }

  Widget _form(BuildContext context) {
    final c = context.psCores;
    final state = ref.watch(authorityRemovalsProvider);
    final offline = ref.watch(networkStatusProvider) == NetworkStatus.offline;
    final missing = _draft.missingLabels;
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        ...authorityNotices(ref, state),
        if (offline)
          const AuthorityNotice(
            icon: Icons.wifi_off_outlined,
            message:
                'Sem conexão. Pode pedir: o pedido fica no aparelho e vai '
                'quando a internet voltar.',
          ),
        Text(
          'Informe os dados do veículo a ser removido.',
          style: TextStyle(fontSize: PsMedidas.letra16, color: c.textoMudo),
        ),
        const SizedBox(height: 12),
        _field(
          key: const Key('authority-plate'),
          controller: _plate,
          label: 'Placa do veículo',
          hint: 'ABC1D23',
          maxLength: 20,
          capitalization: TextCapitalization.characters,
        ),
        _field(
          key: const Key('authority-location'),
          controller: _location,
          label: 'Local do veículo',
          hint: 'Endereço ou ponto de referência',
          maxLength: 500,
        ),
        _field(
          key: const Key('authority-reason'),
          controller: _reason,
          label: 'Motivo (fundamento legal)',
          maxLength: 240,
          lines: 3,
        ),
        if (missing.isNotEmpty)
          AuthorityNotice(
            icon: Icons.info_outline,
            message:
                'Falta: ${missing.join(', ')}. Pode enviar assim mesmo; o '
                'pátio completa depois.',
          ),
        const SizedBox(height: 4),
        PsPrimaryButton(
          label: _saving ? 'Guardando o pedido…' : 'Pedir remoção',
          icon: Icons.local_shipping_outlined,
          onPressed: _saving ? null : _submit,
        ),
        const SizedBox(height: 8),
        Text(
          'O órgão é identificado pela sua credencial.',
          style: TextStyle(fontSize: PsMedidas.letra12, color: c.textoMudo),
        ),
      ],
    );
  }

  Widget _field({
    required Key key,
    required TextEditingController controller,
    required String label,
    required int maxLength,
    String? hint,
    int lines = 1,
    TextCapitalization capitalization = TextCapitalization.sentences,
  }) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: TextField(
      key: key,
      controller: controller,
      maxLength: maxLength,
      maxLines: lines,
      textCapitalization: capitalization,
      onChanged: (_) => setState(() {}),
      decoration: InputDecoration(
        labelText: label,
        hintText: hint,
        counterText: '',
      ),
    ),
  );

  Widget _result(BuildContext context) {
    final c = context.psCores;
    final done = _done!;
    final state = ref.watch(authorityRemovalsProvider);
    // Fora da fila e sem falha, o pedido já está no servidor (quando ele junta
    // a um pedido vivo, a lista mostra a chave do primeiro).
    final situation = state.items
        .where((item) => item.clientActionId == done.id)
        .map((item) => item.situation)
        .firstOrNull;
    final (icon, title, message) = switch (situation) {
      AuthorityRequestSituation.waiting => (
        Icons.schedule,
        'Aguardando sincronizar',
        'O pedido está guardado neste aparelho. Vai sozinho, uma vez só, '
            'quando a conexão voltar.',
      ),
      AuthorityRequestSituation.failed => (
        Icons.error_outline,
        'O pedido não foi aceito',
        'Nada foi registrado; o pedido continua no aparelho, em "Meus '
            'pedidos".',
      ),
      _ => (
        Icons.check_circle_outline,
        'Pedido enviado',
        'O servidor recebeu o pedido. Quando o pátio abrir o atendimento, a '
            'situação muda para Recebido.',
      ),
    };
    final missing = done.draft.missingLabels;
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        ...authorityNotices(ref, state),
        PsEmptyState(icon: icon, title: title, message: message),
        PsCard(
          padding: const EdgeInsets.all(14),
          child: Text(
            [
              'Placa: ${_shown(done.draft.plate)}',
              'Local: ${_shown(done.draft.location)}',
              'Motivo: ${_shown(done.draft.reason)}',
              if (missing.isNotEmpty) 'Falta: ${missing.join(', ')}',
            ].join('\n'),
            style: TextStyle(fontSize: PsMedidas.letra16, color: c.texto),
          ),
        ),
        const SizedBox(height: 16),
        PsPrimaryButton(
          label: 'Pedir outra',
          icon: Icons.add,
          onPressed: () => setState(() => _done = null),
        ),
        const SizedBox(height: 8),
        PsSecondaryButton(
          label: 'Voltar para o início',
          onPressed: () => context.go('/authority'),
        ),
      ],
    );
  }

  static String _shown(String value) =>
      value.trim().isEmpty ? 'não informado' : value.trim();
}

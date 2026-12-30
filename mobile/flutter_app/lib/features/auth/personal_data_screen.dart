import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/auth/auth_notifier.dart';
import '../../core/auth/personal_data_completion_client.dart';
import '../../core/auth/session_renewal.dart';
import '../../shared/theme/ps_cores.dart';
import '../../shared/theme/ps_letra.dart';

const kPersonalDataRoutePath = '/personal-data';

const kPersonalDataFieldLabels = <String, String>{
  'cpf': 'CPF',
  'phone': 'Telefone',
  'name': 'Nome completo',
  'email': 'E-mail',
};

String personalDataFieldLabel(String field) =>
    kPersonalDataFieldLabels[field] ?? field;

/// Quanto resta do prazo, em português. Só exibição: quem autoriza é o
/// `blocked` que vem do servidor.
String personalDataDeadlineMessage(DateTime? deadline, {DateTime? now}) {
  if (deadline == null) return '';
  final remaining = deadline.difference(now ?? DateTime.now());
  if (remaining <= Duration.zero) {
    return 'O prazo para completar seus dados terminou.';
  }
  if (remaining.inHours >= 2) {
    return 'Restam ${remaining.inHours} horas para completar seus dados.';
  }
  if (remaining.inMinutes == 0) {
    return 'Resta menos de 1 minuto para completar seus dados.';
  }
  if (remaining.inMinutes == 1) {
    return 'Resta 1 minuto para completar seus dados.';
  }
  return 'Restam ${remaining.inMinutes} minutos para completar seus dados.';
}

/// Mapa fixo falha → mensagem. A mensagem do servidor nunca aparece.
String personalDataFailureMessage(PersonalDataFailure failure) =>
    switch (failure) {
      PersonalDataFailure.cpfAlreadyUsed =>
        'Este CPF já está em uso por outra pessoa desta organização.',
      PersonalDataFailure.invalidCpf =>
        'O CPF informado não é válido. Confira os números.',
      PersonalDataFailure.invalidData =>
        'Os dados informados não são válidos. Confira e tente novamente.',
      PersonalDataFailure.emailMismatch =>
        'Informe o e-mail atual da sua conta.',
      PersonalDataFailure.notPending => 'Seus dados já estão completos.',
    };

const kPersonalDataNetworkMessage =
    'Não foi possível conectar agora. Tente novamente.';

/// A tela de complementação: só os campos que o servidor diz que faltam.
/// Sessão restrita fica aqui (o roteador prende); sessão pendente chega pelo
/// lembrete e pode voltar ao app no "Deixar para depois".
class PersonalDataScreen extends ConsumerStatefulWidget {
  const PersonalDataScreen({this.inReminder = false, super.key});

  final bool inReminder;

  static const saveButtonKey = Key('dados-pessoais-salvar');
  static const exitButtonKey = Key('dados-pessoais-sair');
  static const laterButtonKey = Key('dados-pessoais-depois');
  static const bannerKey = Key('dados-pessoais-faixa');
  static const noticeKey = Key('dados-pessoais-aviso');
  static const deadlineKey = Key('dados-pessoais-prazo');
  static const completeKey = Key('dados-pessoais-completo');
  static Key fieldKey(String field) => Key('dados-pessoais-campo-$field');

  @override
  ConsumerState<PersonalDataScreen> createState() => _PersonalDataScreenState();
}

class _PersonalDataScreenState extends ConsumerState<PersonalDataScreen> {
  /// CPF e telefone vivem SÓ aqui, em memória, até o descarte da tela.
  final Map<String, TextEditingController> _controllers = {};
  bool _submitting = false;
  String? _error;
  String? _notice;

  @override
  void dispose() {
    for (final controller in _controllers.values) {
      controller.dispose();
    }
    _controllers.clear();
    super.dispose();
  }

  TextEditingController _controllerFor(String field) =>
      _controllers.putIfAbsent(field, TextEditingController.new);

  Future<void> _submit(List<String> missing) async {
    if (_submitting) return; // nada de duplo envio
    final values = <String, String>{
      for (final field in missing) field: _controllerFor(field).text.trim(),
    };
    final hasContent = values.values.any((text) => text.isNotEmpty);
    if (!hasContent) {
      setState(() {
        _error = 'Preencha pelo menos um campo para salvar.';
        _notice = null;
      });
      return;
    }

    // Atualização parcial: só sai o campo faltante que a pessoa preencheu.
    String? valueOf(String field) {
      final text = values[field];
      return text == null || text.isEmpty ? null : text;
    }

    setState(() {
      _submitting = true;
      _error = null;
      _notice = null;
    });
    try {
      final outcome = await ref
          .read(authStateProvider.notifier)
          .savePersonalData(
            cpf: valueOf('cpf'),
            phone: valueOf('phone'),
            name: valueOf('name'),
            email: valueOf('email'),
          );
      if (!mounted) return;
      switch (outcome) {
        case PersonalDataSaveStatus.completed:
          _close();
        case PersonalDataSaveStatus.partial:
          final missing = ref
              .read(authStateProvider)
              .asData
              ?.value
              .personalData
              ?.missingFields;
          for (final entry in _controllers.entries) {
            if (missing?.contains(entry.key) != true) entry.value.clear();
          }
          setState(() {
            _submitting = false;
            _notice = 'Dados salvos. Continue completando o que falta.';
          });
        case PersonalDataSaveStatus.superseded:
          setState(() => _submitting = false);
      }
    } on PersonalDataValidationError catch (error) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _error = personalDataFailureMessage(error.failure);
      });
    } catch (_) {
      // Erro de rede ou resposta inválida: a tela fica, a sessão e a fila
      // continuam como estão, e a pessoa pode tentar de novo.
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _error = kPersonalDataNetworkMessage;
      });
    }
  }

  void _close() {
    if (widget.inReminder) {
      Navigator.of(context).pop();
    } else {
      context.go('/');
    }
  }

  @override
  Widget build(BuildContext context) {
    final authState = ref.watch(authStateProvider).asData?.value;
    final progress = authState?.personalData;
    final restricted = authState?.isPersonalDataRestricted ?? false;
    final missing = progress?.missingFields ?? const <String>[];

    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 400),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Semantics(
                    header: true,
                    child: Text(
                      'Complete seus dados',
                      style: TextStyle(
                        fontSize: PsLetra.tituloCartao,
                        fontWeight: FontWeight.w800,
                        color: context.psCores.texto,
                        height: 1.25,
                      ),
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    restricted
                        ? 'Para continuar usando o aplicativo, complete os dados que faltam abaixo.'
                        : 'Faltam alguns dados do seu cadastro. Complete agora ou continue trabalhando e volte depois.',
                    style: TextStyle(
                      fontSize: PsLetra.rotulo,
                      color: context.psCores.textoMudo,
                      height: 1.35,
                    ),
                  ),
                  if (progress?.deadline != null) ...[
                    const SizedBox(height: 6),
                    Text(
                      personalDataDeadlineMessage(progress!.deadline),
                      key: PersonalDataScreen.deadlineKey,
                      style: TextStyle(
                        fontSize: PsLetra.legenda,
                        fontWeight: FontWeight.w600,
                        color: context.psCores.textoMudo,
                        height: 1.3,
                      ),
                    ),
                  ],
                  const SizedBox(height: 14),
                  if (_error != null) ...[
                    _Banner(key: PersonalDataScreen.bannerKey, text: _error!),
                    const SizedBox(height: 12),
                  ],
                  if (_notice != null) ...[
                    _Notice(key: PersonalDataScreen.noticeKey, text: _notice!),
                    const SizedBox(height: 12),
                  ],
                  if (missing.isEmpty)
                    Text(
                      'Seus dados estão completos.',
                      key: PersonalDataScreen.completeKey,
                      style: TextStyle(
                        fontSize: PsLetra.rotulo,
                        color: context.psCores.texto,
                      ),
                    )
                  else ...[
                    for (final field in missing) ...[
                      TextFormField(
                        key: PersonalDataScreen.fieldKey(field),
                        controller: _controllerFor(field),
                        decoration: InputDecoration(
                          labelText: personalDataFieldLabel(field),
                        ),
                        enabled: !_submitting,
                        autocorrect: false,
                        enableSuggestions: false,
                        enableIMEPersonalizedLearning: false,
                        keyboardType: switch (field) {
                          'cpf' => TextInputType.number,
                          'phone' => TextInputType.phone,
                          'email' => TextInputType.emailAddress,
                          _ => TextInputType.text,
                        },
                        textInputAction: TextInputAction.next,
                      ),
                      const SizedBox(height: 12),
                    ],
                    SizedBox(
                      width: double.infinity,
                      child: FilledButton(
                        key: PersonalDataScreen.saveButtonKey,
                        onPressed: _submitting ? null : () => _submit(missing),
                        child: _submitting
                            ? Semantics(
                                label: 'Salvando…',
                                child: const SizedBox(
                                  height: 20,
                                  width: 20,
                                  child: CircularProgressIndicator.adaptive(
                                    strokeWidth: 2,
                                  ),
                                ),
                              )
                            : const Text('Salvar dados'),
                      ),
                    ),
                  ],
                  const SizedBox(height: 4),
                  Center(
                    child: restricted
                        ? TextButton(
                            key: PersonalDataScreen.exitButtonKey,
                            style: TextButton.styleFrom(
                              minimumSize: const Size(64, 44),
                            ),
                            onPressed: _submitting
                                ? null
                                : () => ref
                                      .read(authStateProvider.notifier)
                                      .logout(),
                            child: const Text('Sair'),
                          )
                        : TextButton(
                            key: PersonalDataScreen.laterButtonKey,
                            style: TextButton.styleFrom(
                              minimumSize: const Size(64, 44),
                            ),
                            onPressed: _submitting ? null : _close,
                            child: Text(
                              widget.inReminder
                                  ? 'Fechar e continuar trabalhando'
                                  : 'Deixar para depois',
                            ),
                          ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

final _remindedSessionProvider = Provider<ValueNotifier<String?>>((ref) {
  final session = ValueNotifier<String?>(null);
  ref.onDispose(session.dispose);
  return session;
});

class PersonalDataReminderHost extends ConsumerStatefulWidget {
  const PersonalDataReminderHost({required this.child, super.key});

  final Widget child;

  @override
  ConsumerState<PersonalDataReminderHost> createState() =>
      _PersonalDataReminderHostState();
}

class _PersonalDataReminderHostState
    extends ConsumerState<PersonalDataReminderHost> {
  @override
  void initState() {
    super.initState();
    _scheduleReminder();
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(authStateProvider, (_, _) => _scheduleReminder());
    return widget.child;
  }

  void _scheduleReminder() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || ModalRoute.of(context)?.isCurrent != true) return;
      final auth = ref.read(authStateProvider).asData?.value;
      final session = auth?.session;
      if (auth?.isAuthenticated != true ||
          session == null ||
          session.personalData?.missingFields.isNotEmpty != true) {
        return;
      }
      final sessionKey = sessionKeyOf(session);
      final reminded = ref.read(_remindedSessionProvider);
      if (reminded.value == sessionKey) return;
      reminded.value = sessionKey;
      unawaited(
        showDialog<void>(
          context: context,
          barrierDismissible: false,
          builder: (_) => const PersonalDataReminderDialog(),
        ),
      );
    });
  }
}

class PersonalDataReminderDialog extends StatelessWidget {
  const PersonalDataReminderDialog({super.key});

  @override
  Widget build(BuildContext context) =>
      const Dialog.fullscreen(child: PersonalDataScreen(inReminder: true));
}

class _Banner extends StatelessWidget {
  const _Banner({required this.text, super.key});

  final String text;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      liveRegion: true,
      container: true,
      child: Container(
        width: double.infinity,
        padding: const EdgeInsets.all(11),
        decoration: BoxDecoration(
          color: context.psCores.erroFundo,
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: context.psCores.erro),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(
              Icons.error_outline,
              size: 18,
              color: context.psCores.textoSobreEstado(context.psCores.erro),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                text,
                style: TextStyle(
                  fontSize: PsLetra.rotulo,
                  fontWeight: FontWeight.w600,
                  color: context.psCores.textoSobreEstado(context.psCores.erro),
                  height: 1.35,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// Faixa neutra de aviso (salvamento parcial).
class _Notice extends StatelessWidget {
  const _Notice({required this.text, super.key});

  final String text;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      liveRegion: true,
      container: true,
      child: Container(
        width: double.infinity,
        padding: const EdgeInsets.all(11),
        decoration: BoxDecoration(
          color: context.psCores.superficie,
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: context.psCores.borda),
        ),
        child: Text(
          text,
          style: TextStyle(
            fontSize: PsLetra.rotulo,
            fontWeight: FontWeight.w600,
            color: context.psCores.texto,
            height: 1.35,
          ),
        ),
      ),
    );
  }
}

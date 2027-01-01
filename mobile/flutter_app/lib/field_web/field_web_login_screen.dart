import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/auth/auth_repository.dart';
import '../core/network/api_error.dart';
import '../features/auth/auth_models.dart';
import '../shared/brand/patiosul_brand.dart';
import '../shared/theme/ps_cores.dart';
import 'field_web_session.dart';

String fieldWebLoginMessage(Object error) => switch (error) {
  ApiNetworkError() || ApiTimeoutError() =>
    'Não foi possível entrar. Confira a internet e tente de novo.',
  ApiForbiddenError() =>
    'Sua conta não tem acesso. Confira com o administrador se há dados ou senha a atualizar.',
  SecondFactorEnrollmentRequiredError() =>
    'Cadastre a verificação em duas etapas pelo portal web e entre de novo aqui.',
  SecondFactorRequiredError() =>
    'Confirme a verificação em duas etapas para entrar.',
  ApiServerError(statusCode: 429) =>
    'Muitas tentativas. Aguarde e tente de novo.',
  _ =>
    'Não foi possível entrar. Confira o e-mail e a senha ou tente mais tarde.',
};

/// Mesmo desenho da entrada da autoridade, usando o login do app de campo.
class FieldWebLoginScreen extends StatefulWidget {
  const FieldWebLoginScreen({
    super.key,
    required this.session,
    required this.online,
  });
  final FieldWebSession session;
  final bool online;

  @override
  State<FieldWebLoginScreen> createState() => _FieldWebLoginScreenState();
}

class _FieldWebLoginScreenState extends State<FieldWebLoginScreen> {
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _code = TextEditingController();
  List<TenantChoice> _organizations = const [];
  String? _error;

  @override
  void dispose() {
    _email.dispose();
    _password.dispose();
    _code.dispose();
    super.dispose();
  }

  Future<void> _verify() async {
    try {
      await widget.session.verifySecondFactor(_code.text.trim());
    } catch (_) {
      if (mounted) {
        setState(
          () => _error = 'Não foi possível confirmar o código. Tente de novo.',
        );
      }
    } finally {
      if (mounted) {
        _code.clear();
      }
    }
  }

  Future<void> _enter([String? organization]) async {
    if (widget.session.busy || !widget.online) return;
    if (_email.text.trim().isEmpty || _password.text.isEmpty) {
      setState(() => _error = 'Informe o usuário e a senha.');
      return;
    }
    setState(() => _error = null);
    try {
      await widget.session.login(
        email: _email.text.trim(),
        password: _password.text,
        tenantId: organization,
      );
      _password.clear();
    } on TenantSelectionRequiredError catch (error) {
      if (mounted) setState(() => _organizations = error.tenants);
    } catch (error) {
      _password.clear();
      if (mounted) {
        setState(() {
          _error = fieldWebLoginMessage(error);
          _organizations = [];
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final session = widget.session;
    final canEnter = !session.busy && widget.online;
    final colors = context.psCores;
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
                  Row(
                    children: [
                      Image.asset(
                        patiosulIconeAsset,
                        width: 44,
                        height: 44,
                        excludeFromSemantics: true,
                      ),
                      const SizedBox(width: 12),
                      const Expanded(
                        child: Text(
                          patiosulNome,
                          style: TextStyle(
                            fontWeight: FontWeight.w800,
                            fontSize: 18,
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 20),
                  Container(
                    padding: const EdgeInsets.all(18),
                    decoration: BoxDecoration(
                      color: colors.superficie,
                      borderRadius: BorderRadius.circular(16),
                      border: Border.all(color: colors.borda),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Text(
                          'Entrar',
                          style: Theme.of(context).textTheme.headlineSmall,
                        ),
                        const SizedBox(height: 16),
                        if (!widget.online) const _Notice(fieldWebOffline),
                        if (_error ?? session.notice case final message?)
                          _Notice(message),
                        if (session.challenge?.purpose ==
                            SecondFactorPurpose.verify) ...[
                          TextField(
                            key: const Key('field-mfa'),
                            controller: _code,
                            enabled: canEnter,
                            autofillHints: null,
                            autocorrect: false,
                            enableSuggestions: false,
                            keyboardType: TextInputType.number,
                            decoration: const InputDecoration(
                              labelText: 'Código de verificação',
                            ),
                          ),
                          const SizedBox(height: 16),
                          FilledButton(
                            onPressed: canEnter ? _verify : null,
                            child: const Text('Confirmar código'),
                          ),
                          TextButton(
                            onPressed: () {
                              _code.clear();
                              unawaitedLogout();
                            },
                            child: const Text('Voltar'),
                          ),
                        ] else if (_organizations.isNotEmpty) ...[
                          const Text(kTenantSelectionRequiredMessage),
                          for (final org in _organizations)
                            Padding(
                              padding: const EdgeInsets.only(top: 8),
                              child: OutlinedButton(
                                onPressed: canEnter
                                    ? () => _enter(org.id)
                                    : null,
                                child: Text(org.name),
                              ),
                            ),
                          TextButton(
                            onPressed: session.busy
                                ? null
                                : () => setState(() {
                                    _organizations = [];
                                    _password.clear();
                                  }),
                            child: const Text('Voltar'),
                          ),
                        ] else ...[
                          TextField(
                            key: const Key('field-email'),
                            controller: _email,
                            enabled: !session.busy,
                            minLines: 1,
                            maxLines: 2,
                            inputFormatters: [
                              FilteringTextInputFormatter.singleLineFormatter,
                            ],
                            autofillHints: null,
                            autocorrect: false,
                            enableSuggestions: false,
                            decoration: const InputDecoration(
                              labelText: 'Usuário ou e-mail',
                            ),
                          ),
                          const SizedBox(height: 14),
                          TextField(
                            key: const Key('field-password'),
                            controller: _password,
                            enabled: !session.busy,
                            obscureText: true,
                            autofillHints: null,
                            autocorrect: false,
                            enableSuggestions: false,
                            onSubmitted: canEnter ? (_) => _enter() : null,
                            decoration: const InputDecoration(
                              labelText: 'Senha',
                            ),
                          ),
                          const SizedBox(height: 18),
                          FilledButton(
                            key: const Key('field-enter'),
                            onPressed: canEnter ? () => _enter() : null,
                            child: Text(
                              session.busy ? 'Conferindo o acesso' : 'Entrar',
                            ),
                          ),
                        ],
                        if (session.busy) const LinearProgressIndicator(),
                      ],
                    ),
                  ),
                  const SizedBox(height: 16),
                  const Text(
                    'Use o mesmo acesso do aplicativo.\n'
                    'O acesso vale até você sair, recarregar ou fechar esta aba.',
                    textAlign: TextAlign.center,
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  void unawaitedLogout() {
    unawaited(widget.session.logout());
  }
}

class _Notice extends StatelessWidget {
  const _Notice(this.message);
  final String message;
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 14),
    child: Semantics(liveRegion: true, child: Text(message)),
  );
}

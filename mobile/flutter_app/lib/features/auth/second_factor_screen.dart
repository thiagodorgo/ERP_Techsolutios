import 'package:flutter/material.dart';

import 'auth_models.dart';

class SecondFactorScreen extends StatefulWidget {
  const SecondFactorScreen({
    required this.challenge,
    required this.onSubmit,
    required this.onBack,
    super.key,
  });

  final SecondFactorChallenge challenge;
  final Future<void> Function(String code) onSubmit;
  final VoidCallback onBack;

  @override
  State<SecondFactorScreen> createState() => _SecondFactorScreenState();
}

class _SecondFactorScreenState extends State<SecondFactorScreen> {
  final _controller = TextEditingController();
  final _focus = FocusNode();
  bool _recovery = false;
  bool _sending = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _focus.requestFocus());
  }

  @override
  void dispose() {
    _controller.dispose();
    _focus.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_sending || _controller.text.trim().isEmpty) return;
    setState(() => _sending = true);
    try {
      await widget.onSubmit(_controller.text.trim());
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final enrollment = widget.challenge.purpose == SecondFactorPurpose.enroll;
    return Scaffold(
      appBar: AppBar(
        title: Text(enrollment ? 'Proteja sua conta' : 'Confirme que é você'),
      ),
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: enrollment
              ? Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text(
                      'Sua conta exige o segundo fator. Faça o cadastro pelo portal web e entre de novo aqui.',
                    ),
                    const SizedBox(height: 24),
                    OutlinedButton(
                      onPressed: widget.onBack,
                      child: const Text('Voltar ao login'),
                    ),
                  ],
                )
              : Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    TextField(
                      controller: _controller,
                      focusNode: _focus,
                      keyboardType: _recovery
                          ? TextInputType.text
                          : TextInputType.number,
                      minLines: 1,
                      decoration: InputDecoration(
                        labelText: _recovery
                            ? 'Código de recuperação'
                            : 'Código de 6 dígitos',
                      ),
                    ),
                    TextButton(
                      onPressed: () => setState(() {
                        _recovery = !_recovery;
                        _controller.clear();
                      }),
                      child: Text(
                        _recovery
                            ? 'Usar código do aplicativo'
                            : 'Usar um código de recuperação',
                      ),
                    ),
                    const SizedBox(height: 8),
                    SizedBox(
                      height: 48,
                      child: FilledButton(
                        onPressed: _sending ? null : _submit,
                        child: Text(_sending ? 'Confirmando…' : 'Confirmar'),
                      ),
                    ),
                    // Sair daqui com a sessão sendo gravada deixaria no aparelho
                    // um acesso que a pessoa abandonou.
                    TextButton(
                      onPressed: _sending ? null : widget.onBack,
                      child: const Text('Voltar ao login'),
                    ),
                  ],
                ),
        ),
      ),
    );
  }
}

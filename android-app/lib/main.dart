import 'package:flutter/material.dart';
import 'ui/core/snabby_theme.dart';
import 'ui/features/home/view_models/snabby_view_model.dart';
import 'ui/features/home/views/snabby_home_screen.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const SnabbyApp());
}

class SnabbyApp extends StatefulWidget {
  const SnabbyApp({super.key});

  @override
  State<SnabbyApp> createState() => _SnabbyAppState();
}

class _SnabbyAppState extends State<SnabbyApp> {
  late final SnabbyViewModel _vm;

  @override
  void initState() {
    super.initState();
    _vm = SnabbyViewModel();
    _vm.init();
  }

  @override
  void dispose() {
    _vm.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: _vm,
      builder: (context, _) {
        return MaterialApp(
          title: 'Snabby',
          debugShowCheckedModeBanner: false,
          theme: SnabbyTheme.light(),
          darkTheme: SnabbyTheme.dark(),
          themeMode: _vm.isDark ? ThemeMode.dark : ThemeMode.light,
          home: SnabbyHomeScreen(vm: _vm),
        );
      },
    );
  }
}

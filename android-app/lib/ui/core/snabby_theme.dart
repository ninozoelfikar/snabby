import 'package:flutter/material.dart';

class SnabbyColors {
  static const Color lightBg = Color(0xFFFFF4DC);
  static const Color lightSurface = Color(0xFFFFFFFF);
  static const Color lightInk = Color(0xFF1B1530);
  static const Color lightMuted = Color(0xFF6A6382);

  static const Color darkBg = Color(0xFF151226);
  static const Color darkSurface = Color(0xFF221D3B);
  static const Color darkInk = Color(0xFFF6F2FF);
  static const Color darkMuted = Color(0xFFA89FC7);

  static const Color primary = Color(0xFF7A4DFF);
  static const Color primaryDark = Color(0xFF9170FF);
  static const Color lemon = Color(0xFFFFD93D);
  static const Color mint = Color(0xFF3DDBA4);
  static const Color danger = Color(0xFFFF4D4D);
}

class SnabbyTheme {
  static ThemeData light() {
    return ThemeData(
      useMaterial3: true,
      brightness: Brightness.light,
      scaffoldBackgroundColor: SnabbyColors.lightBg,
      colorScheme: const ColorScheme.light(
        primary: SnabbyColors.primary,
        onPrimary: Colors.white,
        secondary: SnabbyColors.lemon,
        onSecondary: SnabbyColors.lightInk,
        surface: SnabbyColors.lightSurface,
        onSurface: SnabbyColors.lightInk,
        error: SnabbyColors.danger,
      ),
      appBarTheme: const AppBarTheme(
        backgroundColor: SnabbyColors.lightSurface,
        foregroundColor: SnabbyColors.lightInk,
        elevation: 0,
        surfaceTintColor: Colors.transparent,
      ),
      cardTheme: CardThemeData(
        color: SnabbyColors.lightSurface,
        elevation: 0,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(18),
          side: const BorderSide(color: SnabbyColors.lightInk, width: 2),
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: SnabbyColors.primary,
          foregroundColor: Colors.white,
          minimumSize: const Size(0, 48),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(14),
            side: const BorderSide(color: SnabbyColors.lightInk, width: 2),
          ),
          textStyle: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15),
        ),
      ),
    );
  }

  static ThemeData dark() {
    return ThemeData(
      useMaterial3: true,
      brightness: Brightness.dark,
      scaffoldBackgroundColor: SnabbyColors.darkBg,
      colorScheme: const ColorScheme.dark(
        primary: SnabbyColors.primaryDark,
        onPrimary: Colors.white,
        secondary: SnabbyColors.lemon,
        onSecondary: SnabbyColors.lightInk,
        surface: SnabbyColors.darkSurface,
        onSurface: SnabbyColors.darkInk,
        error: SnabbyColors.danger,
      ),
      appBarTheme: const AppBarTheme(
        backgroundColor: SnabbyColors.darkSurface,
        foregroundColor: SnabbyColors.darkInk,
        elevation: 0,
        surfaceTintColor: Colors.transparent,
      ),
      cardTheme: CardThemeData(
        color: SnabbyColors.darkSurface,
        elevation: 0,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(18),
          side: const BorderSide(color: Color(0xFF5A4FA0), width: 2),
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: SnabbyColors.primaryDark,
          foregroundColor: Colors.white,
          minimumSize: const Size(0, 48),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(14),
          ),
          textStyle: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15),
        ),
      ),
    );
  }
}

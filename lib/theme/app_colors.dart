import 'package:flutter/material.dart';

class AppColors {
  static const Color bgLight = Color(0xFFF2F5FB);
  static const Color cardWhite = Color(0xFFFFFFFF);
  static const Color deepBlue = Color(0xFF0A192F);
  static const Color brandBlue = Color(0xFF2563EB);
  static const Color neonGreen = Color(0xFF00C853);
  static const Color softGreen = Color(0xFF16A34A);
  static const Color textDark = Color(0xFF111827);
  static const Color textMuted = Color(0xFF6B7280);
  static const Color danger = Color(0xFFEF4444);

  static const LinearGradient ringGradient = LinearGradient(
    begin: Alignment.topLeft,
    end: Alignment.bottomRight,
    colors: [Color(0xFF00C853), Color(0xFF2563EB)],
  );
}

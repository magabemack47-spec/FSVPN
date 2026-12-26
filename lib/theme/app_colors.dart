import 'package:flutter/material.dart';

class AppColors {
  static const Color bgLight = Color(0xFF120607);
  static const Color cardWhite = Color(0xFF210B0E);
  static const Color deepBlue = Color(0xFF2A080D);
  static const Color brandBlue = Color(0xFFE11D2E);
  static const Color neonGreen = Color(0xFFFF3347);
  static const Color softGreen = Color(0xFFB91C2B);
  static const Color textDark = Color(0xFFF9EDEF);
  static const Color textMuted = Color(0xFFBFA6AA);
  static const Color danger = Color(0xFFFF5263);

  static const LinearGradient ringGradient = LinearGradient(
    begin: Alignment.topLeft,
    end: Alignment.bottomRight,
    colors: [Color(0xFFFF5263), Color(0xFF9F1020)],
  );
}

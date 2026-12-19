import 'dart:io';
import 'package:device_info_plus/device_info_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uuid/uuid.dart';

class DeviceService {
  static const _key = "fs_vpn_device_id";

  static Future<String> getDeviceId() async {
    final prefs = await SharedPreferences.getInstance();
    String? saved = prefs.getString(_key);
    if (saved != null && saved.isNotEmpty) return saved;

    String id = await _generateLongId();
    await prefs.setString(_key, id);
    return id;
  }

  static Future<String> _generateLongId() async {
    try {
      if (Platform.isAndroid) {
        final info = await DeviceInfoPlugin().androidInfo;
        final base = "${info.id}${info.fingerprint}".replaceAll(RegExp(r'[^A-Za-z0-9]'), '');
        final upper = base.toUpperCase();
        if (upper.length >= 24) return upper.substring(0, 32);
        return (upper + const Uuid().v4().replaceAll('-', '').toUpperCase()).substring(0, 32);
      }
      if (Platform.isIOS) {
        final info = await DeviceInfoPlugin().iosInfo;
        final base = (info.identifierForVendor ?? const Uuid().v4()).replaceAll('-', '').toUpperCase();
        return (base + const Uuid().v4().replaceAll('-', '').toUpperCase()).substring(0, 32);
      }
    } catch (_) {}
    return (const Uuid().v4().replaceAll('-', '').toUpperCase() +
        const Uuid().v4().replaceAll('-', '').toUpperCase()).substring(0, 32);
  }
}
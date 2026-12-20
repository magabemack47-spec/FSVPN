import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:flutter_vless/flutter_vless.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'device_service.dart';

class VpnService {
  final FlutterVless vless = FlutterVless(onStatusChanged: (status) {});

  bool isConnected = false;
  bool isLinked = false;
  String? linkedSubUrl;
  String serverName = "";
  String planName = "";
  String validUntil = "";
  String daysLeft = "";
  double dataUsedGB = 0;
  double dataLimitGB = 5;
  int devicesUsed = 0;
  int devicesMax = 1;
  int pingMs = 0;
  double downloadMB = 0;
  double uploadMB = 0;

  // Admin Emergency Contact (shown only after plug is linked/active)
  static const String adminWhatsApp = "https://wa.me/27622686991";
  static const String adminTelegram = "https://t.me/FourSeven4d7";

  // 🔧 Replace this with your VPS Backend API URL once deployed
  static const String panelApiUrl = "https://your-panel-domain.com";

  Future<void> loadSavedLink() async {
    final prefs = await SharedPreferences.getInstance();
    linkedSubUrl = prefs.getString("fs_linked_sub");
    serverName = prefs.getString("fs_server_name") ?? "";
    planName = prefs.getString("fs_plan_name") ?? "";
    validUntil = prefs.getString("fs_valid_until") ?? "";
    daysLeft = prefs.getString("fs_days_left") ?? "";
    isLinked = linkedSubUrl != null && linkedSubUrl!.isNotEmpty;
  }

  Future<void> saveLocalLink({
    required String subUrl,
    required String server,
    required String plan,
    required String valid,
    required String days,
  }) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString("fs_linked_sub", subUrl.trim());
    await prefs.setString("fs_server_name", server);
    await prefs.setString("fs_plan_name", plan);
    await prefs.setString("fs_valid_until", valid);
    await prefs.setString("fs_days_left", days);

    linkedSubUrl = subUrl.trim();
    serverName = server;
    planName = plan;
    validUntil = valid;
    daysLeft = days;
    isLinked = true;
  }

  Future<void> unlinkDevice() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove("fs_linked_sub");
    await prefs.remove("fs_server_name");
    await prefs.remove("fs_plan_name");
    await prefs.remove("fs_valid_until");
    await prefs.remove("fs_days_left");
    linkedSubUrl = null;
    serverName = "";
    planName = "";
    validUntil = "";
    daysLeft = "";
    isLinked = false;
    if (isConnected) await disconnect();
  }

  Future<void> connect() async {
    if (!isLinked || linkedSubUrl == null || linkedSubUrl!.isEmpty) {
      throw Exception("No active plug found. Please activate your Device ID first.");
    }

    final res = await http.get(Uri.parse(linkedSubUrl!));
    if (res.statusCode != 200) {
      throw Exception("Could not fetch VPN config from server.");
    }

    String body = res.body.trim();
    if (!body.contains("://")) {
      try {
        body = utf8.decode(base64.decode(body));
      } catch (_) {}
    }

    final links = const LineSplitter()
        .convert(body)
        .where((l) => l.trim().isNotEmpty && l.contains("://"))
        .toList();

    if (links.isEmpty) {
      throw Exception("No valid VPN server links found.");
    }

    final rawLink = links.first.trim();
    final parsed = FlutterVless.parse(rawLink);
    final config = parsed.getFullConfiguration();

    await vless.initializeVless(
      providerBundleIdentifier: 'com.fourseven.fs_vpn',
      groupIdentifier: 'group.com.fourseven.fs_vpn',
    );

    if (await vless.requestPermission()) {
      await vless.startVless(remark: parsed.remark, config: config);
      isConnected = true;
      serverName = parsed.remark;
      pingMs = 35;
    } else {
      throw Exception("VPN permission denied.");
    }
  }

  Future<void> disconnect() async {
    await vless.stopVless();
    isConnected = false;
  }

  // Sends Device ID to panel to check if reseller/admin activated a plug
  Future<Map<String, dynamic>> refreshFromPanel() async {
    try {
      final deviceId = await DeviceService.getDeviceId();
      final res = await http.get(
        Uri.parse("$panelApiUrl/api/client/profile?device_id=$deviceId"),
      );
      if (res.statusCode != 200) return {"status": "unlinked"};
      final data = jsonDecode(res.body);

      if (data["status"] == "active" && data["subscription_url"] != null) {
        await saveLocalLink(
          subUrl: data["subscription_url"],
          server: data["server_name"] ?? "FS Fast Node",
          plan: data["plan_name"] ?? "Unlimited Plug",
          valid: data["valid_until"] ?? "Active",
          days: data["days_left"] ?? "Active",
        );
        dataLimitGB = (data["data_limit_gb"] ?? 5).toDouble();
        dataUsedGB = (data["data_used_gb"] ?? 0).toDouble();
      }
      return data;
    } catch (_) {
      return {"status": "offline"};
    }
  }

  Future<bool> requestActivationByResellerCode(String resellerCode) async {
    try {
      final deviceId = await DeviceService.getDeviceId();
      final res = await http.post(
        Uri.parse("$panelApiUrl/api/client/request"),
        headers: {"Content-Type": "application/json"},
        body: jsonEncode({
          "device_id": deviceId,
          "reseller_code": resellerCode.trim(),
          "note": "Client wants to buy / plug this device",
        }),
      );
      return res.statusCode == 200;
    } catch (_) {
      return false;
    }
  }

  Future<bool> sendHeartbeat() async {
    try {
      final deviceId = await DeviceService.getDeviceId();
      final res = await http.post(
        Uri.parse("$panelApiUrl/api/client/heartbeat"),
        headers: {
          "Content-Type": "application/json",
          "X-Device-ID": deviceId,
        },
        body: jsonEncode({
          "device_id": deviceId,
          "down_mb": downloadMB,
          "up_mb": uploadMB,
        }),
      );
      return res.statusCode == 200;
    } catch (_) {
      return false;
    }
  }
}
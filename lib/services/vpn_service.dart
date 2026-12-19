import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:flutter_vless/flutter_vless.dart';
import 'device_service.dart';

class VpnService {
  final FlutterVless vless = FlutterVless(onStatusChanged: (status) {});

  bool isConnected = false;
  String currentServerName = "Cellc-ZA";
  int pingMs = 80;
  int onlineCount = 446;
  double downloadMB = 101.0;
  double uploadMB = 18.0;

  static const String panelApiUrl = "https://your-panel-domain.com";

  Future<void> connectDemoOrLink(String rawLink) async {
    final parsed = FlutterVless.parse(rawLink);
    final config = parsed.getFullConfiguration();

    await vless.initializeVless(
      providerBundleIdentifier: 'com.fourseven.fsvpn',
      groupIdentifier: 'group.com.fourseven.fsvpn',
    );

    if (await vless.requestPermission()) {
      await vless.startVless(remark: parsed.remark, config: config);
      isConnected = true;
    }
  }

  Future<void> disconnect() async {
    await vless.stopVless();
    isConnected = false;
  }

  Future<bool> sendHeartbeat(String clientToken) async {
    try {
      final deviceId = await DeviceService.getDeviceId();
      final res = await http.post(
        Uri.parse("$panelApiUrl/api/client/heartbeat"),
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer $clientToken",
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
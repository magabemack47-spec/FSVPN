import 'dart:async';
import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:flutter_vless/flutter_vless.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'device_service.dart';

class Announcement {
  final String title;
  final String body;
  final String date;
  Announcement({required this.title, required this.body, required this.date});
}

class VpnService {
  final FlutterVless vless = FlutterVless(onStatusChanged: (status) {});

  bool isConnected = false;
  bool isLinked = false;
  bool isConnecting = false;
  String? linkedSubUrl;
  String serverName = "";
  String planName = "";
  String validUntil = "";
  String daysLeft = "";
  double dataUsedGB = 0;
  double dataLimitGB = 0;
  int pingMs = 0;
  double downloadMB = 0;
  double uploadMB = 0;
  String allowedBypassApps = "";
  bool autoConnect = false;

  List<Announcement> announcements = [];
  final List<String> liveLogs = [];
  final _logController = StreamController<List<String>>.broadcast();
  Stream<List<String>> get logStream => _logController.stream;

  static const String adminWhatsApp = "https://wa.me/27622686991";
  static const String adminTelegram = "https://t.me/FourSeven4d7";
  static const String panelApiUrl = "https://your-panel-domain.com";

  void addLog(String message) {
    final now = DateTime.now();
    final t =
        "${now.hour.toString().padLeft(2, '0')}:${now.minute.toString().padLeft(2, '0')}:${now.second.toString().padLeft(2, '0')}";
    liveLogs.add("[$t] $message");
    if (liveLogs.length > 200) liveLogs.removeAt(0);
    _logController.add(List.from(liveLogs));
  }

  Future<void> loadSavedLink() async {
    final prefs = await SharedPreferences.getInstance();
    linkedSubUrl = prefs.getString("fs_linked_sub");
    serverName = prefs.getString("fs_server_name") ?? "";
    planName = prefs.getString("fs_plan_name") ?? "";
    validUntil = prefs.getString("fs_valid_until") ?? "";
    daysLeft = prefs.getString("fs_days_left") ?? "";
    dataLimitGB = prefs.getDouble("fs_data_limit") ?? 0;
    dataUsedGB = prefs.getDouble("fs_data_used") ?? 0;
    allowedBypassApps = prefs.getString("fs_bypass_apps") ?? "";
    autoConnect = prefs.getBool("fs_auto_connect") ?? false;
    isLinked = linkedSubUrl != null && linkedSubUrl!.isNotEmpty;
  }

  Future<void> saveLocalLink({
    required String subUrl,
    required String server,
    required String plan,
    required String valid,
    required String days,
    double limitGB = 0,
    double usedGB = 0,
  }) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString("fs_linked_sub", subUrl.trim());
    await prefs.setString("fs_server_name", server);
    await prefs.setString("fs_plan_name", plan);
    await prefs.setString("fs_valid_until", valid);
    await prefs.setString("fs_days_left", days);
    await prefs.setDouble("fs_data_limit", limitGB);
    await prefs.setDouble("fs_data_used", usedGB);
    linkedSubUrl = subUrl.trim();
    serverName = server;
    planName = plan;
    validUntil = valid;
    daysLeft = days;
    dataLimitGB = limitGB;
    dataUsedGB = usedGB;
    isLinked = true;
    addLog("Device activated. Plug: $plan");
  }

  Future<void> setBypassApps(String apps) async {
    allowedBypassApps = apps;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString("fs_bypass_apps", apps);
  }

  Future<void> setAutoConnect(bool value) async {
    autoConnect = value;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool("fs_auto_connect", value);
  }

  Future<void> unlinkDevice() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.clear();
    linkedSubUrl = null;
    serverName = "";
    planName = "";
    validUntil = "";
    daysLeft = "";
    dataLimitGB = 0;
    dataUsedGB = 0;
    announcements = [];
    isLinked = false;
    if (isConnected) await disconnect();
    addLog("Device unlinked");
  }

  Future<void> requestVpnPermissionOnly() async {
    await vless.initializeVless(
      providerBundleIdentifier: 'com.fourseven.fs_vpn',
      groupIdentifier: 'group.com.fourseven.fs_vpn',
    );
    await vless.requestPermission();
  }

  Future<void> connect() async {
    if (!isLinked || linkedSubUrl == null || linkedSubUrl!.isEmpty) {
      throw Exception("No active plug. Send your Device ID to the seller first.");
    }
    if (isConnecting || isConnected) return;

    isConnecting = true;
    addLog("Fetching server configuration...");
    try {
      final res = await http.get(Uri.parse(linkedSubUrl!));
      if (res.statusCode != 200) throw Exception("Could not fetch VPN config.");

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
      if (links.isEmpty) throw Exception("No valid VPN servers in subscription.");

      final rawLink = links.first.trim();
      final parsed = FlutterVless.parse(rawLink);
      final config = parsed.getFullConfiguration();

      addLog("Requesting VPN permission...");
      await vless.initializeVless(
        providerBundleIdentifier: 'com.fourseven.fs_vpn',
        groupIdentifier: 'group.com.fourseven.fs_vpn',
      );

      if (!await vless.requestPermission()) {
        throw Exception("VPN permission denied.");
      }

      addLog("Starting tunnel to ${parsed.remark}...");
      await vless.startVless(remark: parsed.remark, config: config);
      isConnected = true;
      serverName = parsed.remark;
      pingMs = 32;
      addLog("Tunnel established (${parsed.remark})");
    } catch (e) {
      addLog("Connection error: $e");
      rethrow;
    } finally {
      isConnecting = false;
    }
  }

  Future<void> disconnect() async {
    try {
      await vless.stopVless();
    } catch (_) {}
    isConnected = false;
    addLog("Disconnected");
  }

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
          server: data["server_name"] ?? "FS VPN Node",
          plan: data["plan_name"] ?? "Active Plug",
          valid: data["valid_until"] ?? "",
          days: data["days_left"] ?? "",
          limitGB: (data["data_limit_gb"] ?? 0).toDouble(),
          usedGB: (data["data_used_gb"] ?? 0).toDouble(),
        );
      }
      await fetchAnnouncements();
      return data;
    } catch (_) {
      return {"status": "offline"};
    }
  }

  Future<void> fetchAnnouncements() async {
    try {
      final res = await http.get(Uri.parse("$panelApiUrl/api/client/announcements"));
      if (res.statusCode == 200) {
        final List list = jsonDecode(res.body);
        announcements = list
            .map((a) => Announcement(
                  title: a["title"] ?? "Announcement",
                  body: a["body"] ?? "",
                  date: a["date"] ?? "",
                ))
            .toList();
      }
    } catch (_) {}
  }

  Future<bool> sendClientMessage(String text) async {
    try {
      final deviceId = await DeviceService.getDeviceId();
      final res = await http.post(
        Uri.parse("$panelApiUrl/api/client/message"),
        headers: {"Content-Type": "application/json"},
        body: jsonEncode({"device_id": deviceId, "text": text}),
      );
      return res.statusCode == 200;
    } catch (_) {
      return false;
    }
  }
}
import 'dart:async';
import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:flutter_vless/flutter_vless.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:url_launcher/url_launcher.dart';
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
  bool isBlocked = false;
  bool isExpired = false;
  String statusMessage = "";
  String? linkedSubUrl;
  String serverName = "";
  String planName = "";
  String network = "";
  String hostNetwork = "";
  String validUntil = "";
  String daysLeft = "";
  double dataUsedGB = 0;
  double dataLimitGB = 0;
  int pingMs = 0;
  double downloadMB = 0;
  double uploadMB = 0;
  bool autoConnect = false;

  List<Announcement> announcements = [];
  final List<String> liveLogs = [];
  final _logController = StreamController<List<String>>.broadcast();
  Stream<List<String>> get logStream => _logController.stream;

  static const String adminWhatsApp = "https://wa.me/27622686991";
  static const String adminTelegram = "https://t.me/FourSeven4d7";
  static const String panelApiUrl = "https://fsvpn.vercel.app";
  static const String updateApkUrl =
      "https://github.com/magabemack47-spec/FSVPN/releases/download/v1.0.1/app-release.apk";
  static const int updateVersionCode = 3;

  Timer? _refreshTimer;
  Timer? _heartbeatTimer;

  void addLog(String message) {
    final now = DateTime.now();
    final t =
        "${now.hour.toString().padLeft(2, '0')}:${now.minute.toString().padLeft(2, '0')}:${now.second.toString().padLeft(2, '0')}";
    liveLogs.add("[$t] $message");
    if (liveLogs.length > 200) liveLogs.removeAt(0);
    _logController.add(List.from(liveLogs));
  }

  void startRealTime({required VoidCallback onChanged}) {
    _refreshTimer?.cancel();
    _heartbeatTimer?.cancel();

    _refreshTimer = Timer.periodic(const Duration(seconds: 30), (_) async {
      await refreshFromPanel();
      if (!isLinked && isConnected) {
        await disconnect();
      }
      onChanged();
    });

    _heartbeatTimer = Timer.periodic(const Duration(seconds: 15), (_) async {
      if (isConnected) {
        downloadMB += 2;
        uploadMB += 1;
        await sendHeartbeat();
      }
    });
  }

  void stopRealTime() {
    _refreshTimer?.cancel();
    _heartbeatTimer?.cancel();
  }

  Future<void> loadSavedLink() async {
    final prefs = await SharedPreferences.getInstance();
    autoConnect = prefs.getBool("fs_auto_connect") ?? false;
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
    network = "";
    hostNetwork = "";
    validUntil = "";
    daysLeft = "";
    dataLimitGB = 0;
    dataUsedGB = 0;
    announcements = [];
    isLinked = false;
    isBlocked = false;
    isExpired = false;
    statusMessage = "NO ACTIVE PLUG";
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
      String body = linkedSubUrl!.trim();
      if (!body.contains("://")) {
        final res = await http.get(Uri.parse(body));
        if (res.statusCode != 200) throw Exception("Could not fetch VPN config.");
        body = res.body.trim();
        if (!body.contains("://")) {
          body = utf8.decode(base64.decode(body));
        }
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

  Future<void> refreshFromPanel() async {
    try {
      final deviceId = await DeviceService.getDeviceId();
      final res = await http.get(
        Uri.parse("$panelApiUrl/api/client/profile?device_id=$deviceId"),
      );
      if (res.statusCode != 200) {
        isLinked = false;
        isBlocked = false;
        isExpired = false;
        statusMessage = "NO ACTIVE PLUG";
        return;
      }
      final data = jsonDecode(res.body);
      final status = data["status"] ?? "";

      if (status == "active" && data["subscription_url"] != null) {
        linkedSubUrl = data["subscription_url"];
        serverName = data["server_name"] ?? "FS VPN Node";
        planName = data["plan_name"] ?? "Active Plug";
        network = data["network"] ?? "Telkom";
        hostNetwork = data["host_network"] ?? network;
        validUntil = data["valid_until"] ?? "";
        daysLeft = data["days_left"] ?? "";
        dataLimitGB = (data["data_limit_gb"] ?? 0).toDouble();
        dataUsedGB = (data["data_used_gb"] ?? 0).toDouble();
        isLinked = true;
        isBlocked = false;
        isExpired = false;
        statusMessage = "";
      } else if (status == "blocked") {
        isLinked = false;
        isBlocked = true;
        isExpired = false;
        statusMessage = "BLOCKED";
        if (isConnected) await disconnect();
      } else if (status == "expired") {
        isLinked = false;
        isBlocked = false;
        isExpired = true;
        statusMessage = "RENEW UR PLUG";
        if (isConnected) await disconnect();
      } else {
        isLinked = false;
        isBlocked = false;
        isExpired = false;
        statusMessage = "NO ACTIVE PLUG";
        if (isConnected) await disconnect();
      }

      await fetchAnnouncements();
    } catch (_) {}
  }

  Future<void> fetchAnnouncements() async {
    try {
      final res = await http.get(Uri.parse("$panelApiUrl/api/client/announcements"));
      if (res.statusCode == 200) {
        final List list = jsonDecode(res.body);
        final now = DateTime.now();
        announcements = [];
        for (final a in list) {
          final rawDate = (a["date"] ?? "").toString();
          final dt = DateTime.tryParse(rawDate);
          if (dt != null) {
            final ageHours = now.difference(dt).inHours;
            if (ageHours >= 5) continue;
          }
          announcements.add(Announcement(
            title: "From The Owner",
            body: a["body"] ?? "",
            date: rawDate,
          ));
        }
      }
    } catch (_) {}
  }

  Future<void> sendHeartbeat() async {
    try {
      final deviceId = await DeviceService.getDeviceId();
      await http.post(
        Uri.parse("$panelApiUrl/api/client/heartbeat"),
        headers: {"Content-Type": "application/json"},
        body: jsonEncode({
          "device_id": deviceId,
          "down_mb": downloadMB,
          "up_mb": uploadMB,
        }),
      );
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

  Future<Map<String, dynamic>?> checkForUpdate() async {
    try {
      final info = await PackageInfo.fromPlatform();
      final currentCode = int.tryParse(info.buildNumber) ?? 1;
      if (updateVersionCode > currentCode) {
        return {
          "latest": updateVersionCode,
          "url": updateApkUrl,
          "notes": "New FS VPN update available"
        };
      }
      return null;
    } catch (_) {
      return null;
    }
  }

  Future<void> openUpdateUrl(String url) async {
    await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
  }
}
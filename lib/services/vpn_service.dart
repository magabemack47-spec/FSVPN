import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:apk_sideload/install_apk.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_vless/flutter_vless.dart';
import 'package:http/http.dart' as http;
import 'package:package_info_plus/package_info_plus.dart';
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'device_service.dart';

class Announcement {
  final String title;
  final String body;
  final String date;

  Announcement({
    required this.title,
    required this.body,
    required this.date,
  });
}

class VpnService {
  VpnService() {
    vless = FlutterVless(onStatusChanged: (status) {
      addLog('VPN engine status: $status');
    });
  }

  late final FlutterVless vless;

  static const String panelApiUrl = 'https://fsvpn.vercel.app';
  static const String adminWhatsApp = 'https://wa.me/27622686991';
  static const String adminTelegram = 'https://t.me/FourSeven4d7';

  static const Duration requestTimeout = Duration(seconds: 20);

  bool isConnected = false;
  bool isLinked = false;
  bool isConnecting = false;
  bool isBlocked = false;
  bool isExpired = false;

  String statusMessage = '';
  String? linkedSubUrl;

  String serverName = '';
  String planName = '';
  String network = '';
  String hostNetwork = '';
  String validUntil = '';
  String daysLeft = '';

  double dataUsedGB = 0;
  double dataLimitGB = 0;

  // Zero means that a real ping measurement is not available.
  int pingMs = 0;

  // These are not artificially incremented.
  // They remain zero until real engine traffic counters are integrated.
  double downloadMB = 0;
  double uploadMB = 0;

  bool autoConnect = false;

  List<Announcement> announcements = [];

  final List<String> liveLogs = [];
  final StreamController<List<String>> _logController =
      StreamController<List<String>>.broadcast();

  Stream<List<String>> get logStream => _logController.stream;

  Timer? _refreshTimer;
  Timer? _heartbeatTimer;

  bool _refreshing = false;
  bool _disposed = false;

  void addLog(String message) {
    if (_disposed) return;

    final now = DateTime.now();
    final time =
        '${now.hour.toString().padLeft(2, '0')}:'
        '${now.minute.toString().padLeft(2, '0')}:'
        '${now.second.toString().padLeft(2, '0')}';

    liveLogs.add('[$time] $message');

    if (liveLogs.length > 200) {
      liveLogs.removeAt(0);
    }

    if (!_logController.isClosed) {
      _logController.add(List<String>.from(liveLogs));
    }
  }

  void startRealTime({required VoidCallback onChanged}) {
    _refreshTimer?.cancel();
    _heartbeatTimer?.cancel();

    _refreshTimer = Timer.periodic(
      const Duration(seconds: 30),
      (_) async {
        if (_refreshing || _disposed) return;

        await refreshFromPanel();

        if (!isLinked && isConnected) {
          await disconnect();
        }

        if (!_disposed) onChanged();
      },
    );

    // Heartbeat only reports that the client is active.
    // It does not invent download or upload statistics.
    _heartbeatTimer = Timer.periodic(
      const Duration(seconds: 60),
      (_) async {
        if (isConnected) {
          await sendHeartbeat();
        }
      },
    );
  }

  void stopRealTime() {
    _refreshTimer?.cancel();
    _heartbeatTimer?.cancel();

    _refreshTimer = null;
    _heartbeatTimer = null;
  }

  Future<void> dispose() async {
    stopRealTime();
    _disposed = true;

    if (!_logController.isClosed) {
      await _logController.close();
    }
  }

  Future<void> loadSavedLink() async {
    final prefs = await SharedPreferences.getInstance();
    autoConnect = prefs.getBool('fs_auto_connect') ?? false;
  }

  Future<void> setAutoConnect(bool value) async {
    autoConnect = value;

    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool('fs_auto_connect', value);
  }

  Future<void> unlinkDevice() async {
    if (isConnected) {
      await disconnect();
    }

    // Remove only FS VPN-specific preferences.
    // Do not erase unrelated application settings.
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove('fs_vpn_saved_link');

    linkedSubUrl = null;
    serverName = '';
    planName = '';
    network = '';
    hostNetwork = '';
    validUntil = '';
    daysLeft = '';

    dataLimitGB = 0;
    dataUsedGB = 0;

    announcements = [];

    isLinked = false;
    isBlocked = false;
    isExpired = false;

    statusMessage = 'NO ACTIVE PLUG';

    addLog('Device unlinked');
  }

  Future<void> requestVpnPermissionOnly() async {
    await vless.initializeVless(
      providerBundleIdentifier: 'com.fourseven.fs_vpn',
      groupIdentifier: 'group.com.fourseven.fs_vpn',
    );

    await vless.requestPermission();
  }

  Future<String> _fetchSubscription(String value) async {
    final trimmed = value.trim();

    if (trimmed.isEmpty) {
      throw Exception('The server configuration is empty.');
    }

    final uri = Uri.tryParse(trimmed);

    // A direct VPN configuration is not an HTTP subscription.
    if (uri == null ||
        (uri.scheme != 'https' && uri.scheme != 'http')) {
      return trimmed;
    }

    addLog('Downloading subscription configuration...');

    final response = await http
        .get(
          uri,
          headers: {
            'Accept': 'text/plain, application/json, */*',
            'User-Agent': 'FS-VPN-Android',
          },
        )
        .timeout(requestTimeout);

    if (response.statusCode != 200) {
      throw Exception(
        'Subscription download failed. HTTP ${response.statusCode}',
      );
    }

    String body = response.body.trim();

    if (body.isEmpty) {
      throw Exception('The subscription returned an empty response.');
    }

    // Subscription services commonly return Base64-encoded text.
    if (!body.contains('://')) {
      try {
        final normalized = body.replaceAll(RegExp(r'\s+'), '');
        final decoded = utf8.decode(base64.decode(base64.normalize(normalized)));

        if (decoded.contains('://')) {
          body = decoded;
        }
      } catch (_) {
        // Keep the original response for validation below.
      }
    }

    return body;
  }  Future<List<String>> _parseConfigurationLinks(String body) async {
    final links = <String>[];

    for (final line in const LineSplitter().convert(body)) {
      final value = line.trim();

      if (value.isEmpty || value.startsWith('#')) {
        continue;
      }

      final uri = Uri.tryParse(value);

      if (uri == null) continue;

      const supportedSchemes = [
        'vless',
        'vmess',
        'trojan',
        'ss',
        'socks',
        'http',
      ];

      if (supportedSchemes.contains(uri.scheme.toLowerCase())) {
        links.add(value);
      }
    }

    return links;
  }

  Future<void> connect() async {
    if (!isLinked || linkedSubUrl == null || linkedSubUrl!.isEmpty) {
      throw Exception(
        'No active plug. Send your Device ID to your seller first.',
      );
    }

    if (isConnecting || isConnected) return;

    isConnecting = true;
    pingMs = 0;

    addLog('Preparing VPN connection...');

    try {
      final body = await _fetchSubscription(linkedSubUrl!);
      final links = await _parseConfigurationLinks(body);

      if (links.isEmpty) {
        throw Exception(
          'No supported VPN configurations were found in the subscription.',
        );
      }

      // Temporary compatibility: use the first configuration.
      // A server selector will be added when the panel returns
      // a structured list of configurations.
      final rawLink = links.first;

      addLog('Parsing VPN configuration...');

      final parsed = FlutterVless.parse(rawLink);
      final config = parsed.getFullConfiguration();

      addLog('Requesting Android VPN permission...');

      await vless.initializeVless(
        providerBundleIdentifier: 'com.fourseven.fs_vpn',
        groupIdentifier: 'group.com.fourseven.fs_vpn',
      );

      final permissionGranted = await vless.requestPermission();

      if (!permissionGranted) {
        throw Exception('VPN permission was denied.');
      }

      addLog('Starting VPN tunnel...');

      await vless.startVless(
        remark: parsed.remark,
        config: config,
      );

      isConnected = true;
      serverName = parsed.remark;
      pingMs = 0;

      addLog('VPN engine started: ${parsed.remark}');
      addLog('Ping measurement is not currently available.');
    } catch (error) {
      isConnected = false;
      pingMs = 0;

      addLog('Connection failed: $error');

      rethrow;
    } finally {
      isConnecting = false;
    }
  }

  Future<void> disconnect() async {
    addLog('Stopping VPN tunnel...');

    try {
      await vless.stopVless();
    } catch (error) {
      addLog('VPN stop warning: $error');
    }

    isConnected = false;
    isConnecting = false;
    pingMs = 0;

    addLog('VPN disconnected');
  }

  Future<void> refreshFromPanel() async {
    if (_refreshing) return;

    _refreshing = true;

    try {
      final deviceId = await DeviceService.getDeviceId();

      final uri = Uri.parse(
        '$panelApiUrl/api/client/profile',
      ).replace(
        queryParameters: {'device_id': deviceId},
      );

      final response = await http
          .get(
            uri,
            headers: {'Accept': 'application/json'},
          )
          .timeout(requestTimeout);

      if (response.statusCode == 404) {
        _setInactive('NO ACTIVE PLUG');
        return;
      }

      if (response.statusCode != 200) {
        addLog('Panel returned HTTP ${response.statusCode}');
        return;
      }

      final decoded = jsonDecode(response.body);

      if (decoded is! Map<String, dynamic>) {
        addLog('Invalid profile response from panel.');
        return;
      }

      final data = decoded;
      final status = (data['status'] ?? '').toString().toLowerCase();

      if (status == 'active' &&
          data['subscription_url'] != null &&
          data['subscription_url'].toString().isNotEmpty) {
        linkedSubUrl = data['subscription_url'].toString();

        serverName = (data['server_name'] ?? 'FS VPN Node').toString();
        planName = (data['plan_name'] ?? 'Active Plug').toString();

        network = (data['network'] ?? 'Unknown').toString();
        hostNetwork = (data['host_network'] ?? network).toString();

        validUntil = (data['valid_until'] ?? '').toString();
        daysLeft = (data['days_left'] ?? '').toString();

        dataLimitGB = _toDouble(data['data_limit_gb']);
        dataUsedGB = _toDouble(data['data_used_gb']);

        isLinked = true;
        isBlocked = false;
        isExpired = false;
        statusMessage = '';

        addLog('Account profile refreshed.');
      } else if (status == 'blocked') {
        _setBlocked();

        if (isConnected) await disconnect();
      } else if (status == 'expired') {
        _setExpired();

        if (isConnected) await disconnect();
      } else {
        _setInactive('NO ACTIVE PLUG');

        if (isConnected) await disconnect();
      }

      await fetchAnnouncements();
    } on TimeoutException {
      addLog('Panel connection timed out.');
    } catch (error) {
      addLog('Profile refresh failed: $error');
    } finally {
      _refreshing = false;
    }
  }

  double _toDouble(dynamic value) {
    if (value is num) return value.toDouble();
    return double.tryParse(value?.toString() ?? '') ?? 0;
  }

  void _setInactive(String message) {
    isLinked = false;
    isBlocked = false;
    isExpired = false;
    statusMessage = message;
  }

  void _setBlocked() {
    isLinked = false;
    isBlocked = true;
    isExpired = false;
    statusMessage = 'BLOCKED';
  }

  void _setExpired() {
    isLinked = false;
    isBlocked = false;
    isExpired = true;
    statusMessage = 'RENEW UR PLUG';
  }  Future<void> fetchAnnouncements() async {
    try {
      final response = await http
          .get(
            Uri.parse('$panelApiUrl/api/client/announcements'),
          )
          .timeout(requestTimeout);

      if (response.statusCode != 200) return;

      final decoded = jsonDecode(response.body);

      if (decoded is! List) return;

      final now = DateTime.now();
      final results = <Announcement>[];

      for (final item in decoded) {
        if (item is! Map) continue;

        final rawDate = (item['date'] ?? '').toString();
        final date = DateTime.tryParse(rawDate);

        if (date != null) {
          final age = now.difference(date).inHours;

          if (age >= 5) continue;
        }

        results.add(
          Announcement(
            title: 'From The Owner',
            body: (item['body'] ?? '').toString(),
            date: rawDate,
          ),
        );
      }

      announcements = results;
    } catch (error) {
      addLog('Announcements unavailable: $error');
    }
  }

  Future<void> sendHeartbeat() async {
    try {
      final deviceId = await DeviceService.getDeviceId();

      await http
          .post(
            Uri.parse('$panelApiUrl/api/client/heartbeat'),
            headers: {
              'Content-Type': 'application/json',
            },
            body: jsonEncode({
              'device_id': deviceId,
            }),
          )
          .timeout(requestTimeout);
    } catch (error) {
      addLog('Heartbeat unavailable: $error');
    }
  }

  Future<bool> sendClientMessage(String message) async {
    try {
      final deviceId = await DeviceService.getDeviceId();

      final response = await http
          .post(
            Uri.parse('$panelApiUrl/api/client/message'),
            headers: {
              'Content-Type': 'application/json',
            },
            body: jsonEncode({
              'device_id': deviceId,
              'text': message,
            }),
          )
          .timeout(requestTimeout);

      return response.statusCode == 200;
    } catch (error) {
      addLog('Message could not be sent: $error');
      return false;
    }
  }

  Future<Map<String, dynamic>?> checkForUpdate() async {
    try {
      final info = await PackageInfo.fromPlatform();
      final installedBuild = int.tryParse(info.buildNumber) ?? 0;

      addLog(
        'Installed version: ${info.version} '
        '(build ${info.buildNumber})',
      );

      final response = await http
          .get(
            Uri.parse(
              'https://raw.githubusercontent.com/magabemack47-spec/FSVPN/main/update.json',
            ),
            headers: {'Accept': 'application/json'},
          )
          .timeout(requestTimeout);

      if (response.statusCode != 200) {
        addLog('Update manifest returned HTTP ${response.statusCode}.');
        return null;
      }

      final decoded = jsonDecode(response.body);

      if (decoded is! Map<String, dynamic>) {
        addLog('Update manifest format is invalid.');
        return null;
      }

      final latestBuild = int.tryParse(
            decoded['latest_build']?.toString() ?? '',
          ) ??
          0;

      final minimumBuild = int.tryParse(
            decoded['minimum_supported_build']?.toString() ?? '',
          ) ??
          0;

      final apkUrl = (decoded['apk_url'] ?? '').toString();
      final releasePage = (decoded['release_page'] ?? '').toString();

      final apkUri = Uri.tryParse(apkUrl);
      final releaseUri = Uri.tryParse(releasePage);

      if (latestBuild <= 0 ||
          minimumBuild < 0 ||
          minimumBuild > latestBuild ||
          apkUri == null ||
          apkUri.scheme != 'https' ||
          releaseUri == null ||
          releaseUri.scheme != 'https') {
        addLog('Update manifest contains invalid release information.');
        return null;
      }

      if (latestBuild <= installedBuild) {
        addLog('FS VPN is up to date.');
        return null;
      }

      addLog('A new FS VPN version is available.');

      return {
        'app_name': (decoded['app_name'] ?? 'FS VPN').toString(),
        'latest_version': (decoded['latest_version'] ?? '').toString(),
        'latest_build': latestBuild,
        'minimum_supported_build': minimumBuild,
        'apk_url': apkUrl,
        'release_page': releasePage,
        'release_notes': (decoded['release_notes'] ?? '').toString(),
        'update_required': installedBuild < minimumBuild,
      };
    } catch (error) {
      addLog('Update check unavailable: $error');
      return null;
    }
  }  Future<void> openUpdateUrl(String url) async {
    final uri = Uri.tryParse(url);

    if (uri == null || uri.scheme != 'https') {
      throw Exception('Invalid update URL. HTTPS is required.');
    }

    addLog('Downloading FS VPN update...');

    final response = await http
        .get(
          uri,
          headers: {
            'Accept': 'application/vnd.android.package-archive, */*',
            'User-Agent': 'FS-VPN-Android',
          },
        )
        .timeout(const Duration(minutes: 3));

    if (response.statusCode != 200) {
      throw Exception(
        'APK download failed. HTTP ${response.statusCode}',
      );
    }

    final bytes = response.bodyBytes;

    if (bytes.length < 4 ||
        bytes[0] != 0x50 ||
        bytes[1] != 0x4B) {
      throw Exception(
        'The downloaded file is not a valid APK archive.',
      );
    }

    final directory = await getTemporaryDirectory();
    final apkFile = File('${directory.path}/fs_vpn_update.apk');

    await apkFile.writeAsBytes(bytes, flush: true);

    addLog('APK downloaded successfully.');
    addLog('Opening Android installation screen...');

    await InstallApk().installApk(apkFile.path);

    addLog('Android installer opened. Approve the update to continue.');
  }
}
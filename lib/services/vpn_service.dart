
import 'dart:async';
import 'dart:convert';
import 'package:crypto/crypto.dart';
import 'dart:io';
import 'package:flutter/foundation.dart';
import 'package:apk_sideload/install_apk.dart';
import 'package:http/http.dart' as http;
import 'package:package_info_plus/package_info_plus.dart';
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:sing_box/sing_box.dart';

import 'device_service.dart';

class Announcement {
  final String title; final String body; final String date;
  Announcement({required this.title, required this.body, required this.date});
}
class PlugInfo {
  final int id; final String plugName; final String network; final String hostNetwork;
  final String subscriptionUrl; final String pin; final double dataLimitGb;
  PlugInfo({required this.id, required this.plugName, required this.network, required this.hostNetwork, required this.subscriptionUrl, required this.pin, required this.dataLimitGb});
  factory PlugInfo.fromJson(Map<String, dynamic> j) => PlugInfo(
    id: (j['id'] is num) ? (j['id'] as num).toInt() : int.tryParse(j['id']?.toString() ?? '') ?? 0,
    plugName: (j['plug_name'] ?? '').toString(),
    network: (j['network'] ?? '').toString(),
    hostNetwork: (j['host_network'] ?? '').toString(),
    subscriptionUrl: (j['subscription_url'] ?? '').toString(),
    pin: (j['pin'] ?? '').toString(),
    dataLimitGb: (j['data_limit_gb'] ?? 0).toDouble(),
  );
}

class VpnService {
  VpnService();
  static const String panelApiUrl = 'https://fsvpn.vercel.app';
  static const String adminWhatsApp = 'https://wa.me/27622686991';
  static const String adminTelegram = 'https://t.me/FourSeven4d7';
  static const Duration requestTimeout = Duration(seconds: 20);
  static const String _cachedProfileKey = 'fs_vpn_cached_profile_v1';
  static const String _cachedSubscriptionPrefix = 'fs_vpn_cached_subscription_';

  Future<void> _clearCachedSubscriptions(SharedPreferences prefs) async {
    final keys = prefs.getKeys()
        .where((key) => key.startsWith(_cachedSubscriptionPrefix))
        .toList();
    for (final key in keys) {
      await prefs.remove(key);
    }
  }
  static final http.Client _httpClient = http.Client();
  static Future<void>? _engineInitialization;

  StreamSubscription<SingBoxConnectionStatus>? _statusSubscription;
  StreamSubscription<SingBoxConnectionStats>? _statsSubscription;
  bool _listenersStarted = false;

  bool isConnected = false;
  bool isTunnelConnected = false;
  bool isLinked = false;
  bool isPanelConnected = false;
  bool isConnecting = false;
  bool isVerifying = false;
  bool isBlocked = false;
  bool isExpired = false;

  String statusMessage = '';
  String? linkedSubUrl;

  String serverName = '';
  String planName = '';
  String network = '';
  String hostNetwork = '';
  String validUntil = '';
  String expiresAt = '';
  String accountType = 'subscription';
  String daysLeft = '';

  double dataUsedGB = 0;
  double dataLimitGB = 0;
  int pingMs = 0;
  double downloadMB = 0;
  double uploadMB = 0;
  bool trafficStatsAvailable = false;
  bool autoConnect = false;

  String plugPin = '';
  List<PlugInfo> plugs = [];
  int selectedPlugIndex = 0;
  List<SingBoxServerConfig> serverProfiles = [];
  String? selectedServerId;
  final Map<String, int> serverLatencyMs = {};
  bool autoSelectBestServer = true;

  List<Announcement> announcements = [];
  final List<String> liveLogs = [];
  final StreamController<List<String>> _logController = StreamController<List<String>>.broadcast();
  Stream<List<String>> get logStream => _logController.stream;

  Timer? _refreshTimer; Timer? _heartbeatTimer; Timer? _pingTimer;
  DateTime? connectedSince;
  String get connectionDuration {
    final start = connectedSince;
    if (start == null || !isConnected || !isTunnelConnected) return '00:00:00';
    final elapsed = DateTime.now().difference(start);
    final hours = elapsed.inHours.toString().padLeft(2, '0');
    final minutes = (elapsed.inMinutes % 60).toString().padLeft(2, '0');
    final seconds = (elapsed.inSeconds % 60).toString().padLeft(2, '0');
    return '$hours:$minutes:$seconds';
  }
  void _startConnectionTimer() {
    if (connectedSince != null) return;
    final startedAt = DateTime.now();
    connectedSince = startedAt;
    SharedPreferences.getInstance().then((prefs) => prefs.setString('fs_vpn_connected_since', startedAt.toIso8601String()));
  }
  void _stopConnectionTimer() {
    connectedSince = null;
    SharedPreferences.getInstance().then((prefs) => prefs.remove('fs_vpn_connected_since'));
  }
  bool _refreshing = false; bool _measuringPing = false; bool _heartbeatInFlight = false; bool _disposed = false;
  bool _loggedUnavailableTraffic = false;
  static SingBox get _engine => SingBox.instance;

  Future<void> _ensureEngineInitialized() async {
    if (!_engine.isInitialized) {
      _engineInitialization ??= _engine.initialize(const SingBoxOptions(
        android: SingBoxAndroidOptions(
          notificationTitle: 'FS VPN',
          stopActionTitle: 'Disconnect',
        ),
      ));
      try {
        await _engineInitialization;
      } catch (_) {
        _engineInitialization = null;
        rethrow;
      }
    }
    _listenToEngine();
    // Restore the user's DNS preference after every engine initialization.
    final dnsPrefs = await SharedPreferences.getInstance();
    final savedDns = dnsPrefs.getStringList('fs_vpn_custom_dns');
    if (savedDns != null && savedDns.isNotEmpty) {
      final restored = await _engine.setDnsServers(savedDns);
      if (!restored) {
        addLog('Saved custom DNS could not be restored; using engine defaults.');
      }
    }
  }
  void _listenToEngine() {
    if (_listenersStarted || _disposed) return;
    _listenersStarted = true;
    _statusSubscription = _engine.watchConnectionStatus().listen((status) {
      if (_disposed) return;
      isTunnelConnected = status == SingBoxConnectionStatus.connected;
      if (!isTunnelConnected) {
        isConnected = false;
        pingMs = 0;
        _stopConnectionTimer();
      }
      isConnecting = isVerifying || status == SingBoxConnectionStatus.connecting || status == SingBoxConnectionStatus.disconnecting;
      if (status == SingBoxConnectionStatus.disconnected && !isConnecting) statusMessage = 'DISCONNECTED';
      addLog('VPN engine status: ${status.name}');
    }, onError: (Object error) { addLog('VPN status stream error: $error'); });
    _statsSubscription = _engine.watchConnectionStats().listen((stats) {
      if (_disposed) return;
      downloadMB = stats.downloadTotal / (1024 * 1024);
      uploadMB = stats.uploadTotal / (1024 * 1024);
      trafficStatsAvailable = stats.trafficAvailable;
      if (trafficStatsAvailable) _loggedUnavailableTraffic = false;
    }, onError: (Object error) { addLog('VPN statistics unavailable: $error'); });
  }
  void addLog(String message) {
    if (_disposed) return;
    final now = DateTime.now();
    final time = '${now.hour.toString().padLeft(2,'0')}:${now.minute.toString().padLeft(2,'0')}:${now.second.toString().padLeft(2,'0')}';
    liveLogs.add('[$time] $message');
    if (liveLogs.length > 200) liveLogs.removeAt(0);
    if (!_logController.isClosed) _logController.add(List<String>.from(liveLogs));
  }Future<void> measurePing() async {
  if (!isConnected || _disposed || _measuringPing) {
    if (!isConnected) pingMs = 0;
    return;
  }

  _measuringPing = true;
  try {
    // Measure the active sing-box outbound, not a separate carrier-network request.
    // proxyHead sends the probe through the selected VPN server and supports
    // TCP and UDP-based proxy profiles.
    final result = await _engine
        .pingCurrentServer()
        .timeout(const Duration(seconds: 10));

    if (!_disposed && isConnected) {
      if (result.success) {
        pingMs = result.ping;
      } else {
        pingMs = 0;
        addLog('VPN server ping failed: ' + (result.errorMessage ?? 'No response'));
      }
    }
  } on TimeoutException {
    if (!_disposed) {
      pingMs = 0;
      addLog('VPN server ping timed out.');
    }
  } catch (error) {
    if (!_disposed) {
      pingMs = 0;
      addLog('VPN server ping unavailable: $error');
    }
  } finally {
    _measuringPing = false;
  }
}
void startRealTime({required VoidCallback onChanged}) {
  _refreshTimer?.cancel(); _heartbeatTimer?.cancel(); _pingTimer?.cancel();
  _refreshTimer = Timer.periodic(const Duration(seconds: 30), (_) async {
    if (_refreshing || _disposed) return;
    await refreshFromPanel();
    if (!isLinked && isConnected) await disconnect();
    if (!_disposed) onChanged();
  });
  // A 30-second heartbeat stays safely inside the panel's 90-second
  // online window while reducing write traffic by one third at scale.
  _heartbeatTimer = Timer.periodic(const Duration(seconds: 30), (_) async {
    if (isConnected) await sendHeartbeat();
  });
  // Server latency is diagnostic, not a per-second signal. Probe every 20s
  // to reduce unnecessary network traffic for large customer populations.
  _pingTimer = Timer.periodic(const Duration(seconds: 20), (_) async {
    if (!isConnected || _disposed) { pingMs = 0; if (!_disposed) onChanged(); return; }
    await measurePing();
    if (!_disposed) onChanged();
  });
  if (isConnected) measurePing().then((_) { if (!_disposed) onChanged(); });
}
void stopRealTime() { _refreshTimer?.cancel(); _heartbeatTimer?.cancel(); _pingTimer?.cancel(); _refreshTimer = null; _heartbeatTimer = null; _pingTimer = null; }
Future<void> dispose() async {
  stopRealTime(); _disposed = true;
  await _statusSubscription?.cancel(); await _statsSubscription?.cancel();
  if (!_logController.isClosed) await _logController.close();
}
Future<void> loadSavedLink() async {
  final prefs = await SharedPreferences.getInstance();
  autoConnect = prefs.getBool('fs_auto_connect') ?? false;

  // Restore the last server-confirmed account snapshot so the app opens
  // normally when the phone has no internet connection.
  final cached = prefs.getString(_cachedProfileKey);
  if (cached == null || cached.isEmpty) return;

  try {
    final decoded = jsonDecode(cached);
    if (decoded is! Map<String, dynamic> ||
        decoded['status']?.toString().toLowerCase() != 'active') {
      return;
    }

    final expiryValue = decoded['expires_at']?.toString() ?? '';
    final expiry = DateTime.tryParse(expiryValue);
    if (expiry != null && DateTime.now().isAfter(expiry)) {
      _setExpired();
      addLog('Saved account snapshot has reached its expiry date.');
      return;
    }

    plugPin = (decoded['plug_pin'] ?? '').toString();
    final rawPlugs = decoded['plugs'];
    plugs = [];
    if (rawPlugs is List) {
      for (final item in rawPlugs) {
        if (item is Map) {
          plugs.add(PlugInfo.fromJson(Map<String, dynamic>.from(item)));
        }
      }
    }

    if (plugs.isNotEmpty) {
      selectedPlugIndex = selectedPlugIndex.clamp(0, plugs.length - 1);
      final plug = plugs[selectedPlugIndex];
      linkedSubUrl = plug.subscriptionUrl;
      serverName = plug.plugName.isNotEmpty
          ? plug.plugName
          : (decoded['server_name'] ?? 'FS VPN Node').toString();
      planName = plug.plugName.isNotEmpty
          ? plug.plugName
          : (decoded['plan_name'] ?? 'Active Plug').toString();
      network = plug.network.isNotEmpty
          ? plug.network
          : (decoded['network'] ?? 'Unknown').toString();
      hostNetwork = plug.hostNetwork.isNotEmpty
          ? plug.hostNetwork
          : (decoded['host_network'] ?? network).toString();
    } else {
      linkedSubUrl = (decoded['subscription_url'] ?? '').toString();
      serverName = (decoded['server_name'] ?? 'FS VPN Node').toString();
      planName = (decoded['plan_name'] ?? 'Active Plug').toString();
      network = (decoded['network'] ?? 'Unknown').toString();
      hostNetwork = (decoded['host_network'] ?? network).toString();
    }

    validUntil = (decoded['valid_until'] ?? '').toString();
    expiresAt = (decoded['expires_at'] ?? '').toString();
    accountType = (decoded['account_type'] ?? 'subscription').toString();
    daysLeft = (decoded['days_left'] ?? '').toString();
    dataLimitGB = _toDouble(decoded['data_limit_gb']);
    dataUsedGB = _toDouble(decoded['data_used_gb']);
    isLinked = linkedSubUrl != null && linkedSubUrl!.isNotEmpty;
    isBlocked = false;
    isExpired = false;
    isPanelConnected = false;
    statusMessage = 'OFFLINE - SAVED ACCOUNT';
    addLog('Restored the last saved account. Live status will refresh when online.');
  } catch (error) {
    addLog('Saved account snapshot could not be restored: $error');
  }
}
Future<void> setAutoConnect(bool value) async {
  autoConnect = value;
  final prefs = await SharedPreferences.getInstance();
  await prefs.setBool('fs_auto_connect', value);
}

Future<List<String>> getDnsServers() async {
  await _ensureEngineInitialized();
  return _engine.getDnsServers();
}

Future<void> setDnsServers(List<String> servers) async {
  await _ensureEngineInitialized();
  final normalized = servers.map((value) => value.trim()).where((value) => value.isNotEmpty).toList();
  final updated = await _engine.setDnsServers(normalized);
  if (!updated && normalized.isNotEmpty) {
    throw Exception('One or more DNS addresses are invalid. Use an IP address or a supported encrypted DNS URL.');
  }
  final prefs = await SharedPreferences.getInstance();
  if (normalized.isEmpty) {
    await prefs.remove('fs_vpn_custom_dns');
  } else {
    await prefs.setStringList('fs_vpn_custom_dns', normalized);
  }
  addLog(normalized.isEmpty
      ? 'Custom DNS disabled; sing-box default DNS is active.'
      : 'Custom DNS servers saved and will be restored after app restart (${normalized.length}).');
}
Future<void> openVpnSafetySettings() async {
  await _ensureEngineInitialized();
  await _engine.openVpnSettings();
  addLog('Opened Android VPN settings. Review Always-on VPN and Block connections without VPN options if your Android version provides them.');
}

void clearLogs() {
  liveLogs.clear();
  if (!_logController.isClosed) _logController.add(const []);
  addLog('Diagnostic log cleared.');
}

Future<void> unlinkDevice() async {
  if (isConnected) await disconnect();
  final prefs = await SharedPreferences.getInstance();
  await prefs.remove('fs_vpn_saved_link');
  await prefs.remove(_cachedProfileKey);
  await _clearCachedSubscriptions(prefs);
  linkedSubUrl = null; serverName = ''; planName = ''; network = ''; hostNetwork = '';
  validUntil = ''; expiresAt = ''; accountType = 'subscription'; daysLeft = ''; dataLimitGB = 0; dataUsedGB = 0;
  plugPin = ''; plugs = []; announcements = [];
  isLinked = false; isBlocked = false; isExpired = false;
  statusMessage = 'NO ACTIVE PLUG';
  addLog('Device unlinked');
}
Future<void> requestVpnPermissionOnly() async {
  await _ensureEngineInitialized();
  final granted = await _engine.requestVpnPermission();
  if (!granted) throw Exception('VPN permission was not granted.');
  addLog('Android VPN permission granted.');
}
bool _isDirectProxyUri(Uri uri) {
  final scheme = uri.scheme.toLowerCase();
  return (scheme == 'http' ||
          scheme == 'https' ||
          scheme == 'socks' ||
          scheme == 'socks5') &&
      uri.hasAuthority &&
      uri.host.isNotEmpty &&
      (uri.hasPort || scheme == 'http') &&
      (uri.path.isEmpty || uri.path == '/') &&
      uri.query == null;
}
Future<String> _fetchSubscription(String value) async {
  final trimmed = value.trim();
  if (trimmed.isEmpty) throw Exception('The server configuration is empty.');
  final uri = Uri.tryParse(trimmed);
  if (uri == null) throw Exception('Invalid server configuration.');
  if (_isDirectProxyUri(uri)) return trimmed;
  if (uri.scheme != 'https') {
    if (uri.scheme == 'http') throw Exception('Subscription URLs must use HTTPS.');
    return trimmed;
  }
  addLog('Downloading subscription configuration...');
  final response = await _httpClient.get(uri, headers: {'Accept': 'text/plain, application/json, */*', 'User-Agent': 'FS-VPN-Android'}).timeout(requestTimeout);
  if (response.statusCode != 200) throw Exception('Subscription download failed. HTTP ${response.statusCode}');
  String body = response.body.trim();
  if (body.isEmpty) throw Exception('The subscription returned an empty response.');
  if (!body.contains('://')) {
    try {
      final normalized = body.replaceAll(RegExp(r'\s+'), '');
      final decoded = utf8.decode(base64.decode(base64.normalize(normalized)));
      if (decoded.contains('://')) body = decoded;
    } catch (_) {}
  }
  return body;
}
void _validateSubscriptionBody(String rawBody) {
  var body = rawBody.trim();
  if (body.isEmpty) {
    throw Exception('The subscription returned an empty response.');
  }
  if (utf8.encode(body).length > 2 * 1024 * 1024) {
    throw Exception('Subscription is too large. The maximum supported size is 2 MB.');
  }

  final lowerBody = body.toLowerCase();
  if (lowerBody.startsWith('<!doctype html') ||
      lowerBody.startsWith('<html') ||
      lowerBody.contains('<title>404') ||
      lowerBody.contains('<title>access denied')) {
    throw Exception('The subscription URL returned a web page instead of VPN configuration.');
  }

  // Decode base64 before format detection so JSON, Clash YAML and
  // WireGuard configuration subscriptions receive the same validation.
  if (!body.contains('://') &&
      !body.startsWith('{') &&
      !body.startsWith('[') &&
      !RegExp(r'^proxies\s*:', multiLine: true).hasMatch(body) &&
      !(body.contains('[Interface]') && body.contains('[Peer]'))) {
    final compact = body.replaceAll(RegExp(r'\s+'), '');
    try {
      final normalized = base64.normalize(
        compact.replaceAll('-', '+').replaceAll('_', '/'),
      );
      final decoded = utf8.decode(base64.decode(normalized)).trim();
      if (decoded.isNotEmpty) body = decoded;
    } catch (_) {
      // Leave unrecognised text for the native importer to reject with its
      // own format-specific error.
    }
  }

  // Let sing-box perform the authoritative parsing and config validation.
  // This guard checks only formats that can be safely inspected here. The
  // engine also supports Clash/mihomo YAML and WireGuard .conf subscriptions,
  // which must not be mistaken for malformed one-link-per-line text.
  if (body.startsWith('{') || body.startsWith('[')) {
    dynamic decoded;
    try {
      decoded = jsonDecode(body);
    } catch (_) {
      throw Exception('Subscription JSON is malformed.');
    }
    if (decoded is! Map && decoded is! List) {
      throw Exception('Subscription JSON must be an object or array.');
    }

    final Map<String, dynamic>? config =
        decoded is Map<String, dynamic> ? decoded : null;
    final outbounds = decoded is List
        ? decoded
        : (config?['outbounds'] is List ? config!['outbounds'] as List : null);
    final endpoints = config?['endpoints'];
    const supported = {
      'vless', 'vmess', 'trojan', 'shadowsocks', 'socks', 'http',
      'hysteria', 'hysteria2', 'tuic', 'anytls', 'wireguard', 'trusttunnel', 'masque',
    };
    const nonProxy = {
      'direct', 'block', 'dns', 'selector', 'urltest', 'urltest-group',
    };
    var supportedCount = 0;
    for (final section in [outbounds, endpoints]) {
      if (section == null) continue;
      if (section is! List) {
        throw Exception('Subscription contains an invalid proxy section.');
      }
      for (final item in section) {
        if (item is! Map) {
          throw Exception('Subscription contains an invalid proxy entry.');
        }
        final type = (item['type'] ?? '').toString().toLowerCase();
        if (nonProxy.contains(type)) continue;
        if (!supported.contains(type)) {
          throw Exception('Unsupported protocol "${type.isEmpty ? 'unknown' : type}".');
        }
        if (type == 'wireguard') {
          final peers = item['peers'];
          if (peers is! List || peers.isEmpty) {
            throw Exception('WireGuard configuration has no peers.');
          }
        } else {
          final host = (item['server'] ?? '').toString().trim();
          final port = int.tryParse(
                (item['server_port'] ?? item['port'] ?? '').toString(),
              ) ??
              0;
          if (host.isEmpty || port < 1 || port > 65535) {
            throw Exception('A subscription profile has an invalid server address or port.');
          }
        }
        supportedCount++;
      }
    }
    // SIP008 Shadowsocks subscriptions use a "servers" array instead of
    // sing-box outbounds. The native importer validates their contents.
    final isSip008 = config?['servers'] is List &&
        (config!['servers'] as List).isNotEmpty;
    if (supportedCount == 0 && !isSip008) {
      throw Exception('Subscription JSON contains no supported proxy profiles.');
    }
    return;
  }

  // Clash/mihomo YAML and wg-quick/awg-quick files are parsed by the
  // sing-box package itself. Do not run URI-line validation on these formats.
  if (RegExp(r'^proxies\s*:', multiLine: true).hasMatch(body) ||
      (body.contains('[Interface]') && body.contains('[Peer]'))) {
    return;
  }

  const supportedSchemes = {
    'vless', 'vmess', 'trojan', 'ss',
    'hysteria', 'hysteria2', 'hy2', 'tuic', 'anytls',
    'wireguard', 'wg', 'tt', 'socks', 'socks5', 'socks5h', 'socks4',
    'http', 'https',
  };
  final lines = const LineSplitter()
      .convert(body)
      .map((line) => line.trim())
      .where((line) => line.isNotEmpty && !line.startsWith('#'));
  var count = 0;
  for (final line in lines) {
    final uri = Uri.tryParse(line);
    if (uri == null || uri.scheme.isEmpty) {
      throw Exception('Subscription contains an invalid profile line.');
    }
    final scheme = uri.scheme.toLowerCase();
    if (!supportedSchemes.contains(scheme)) {
      throw Exception('Unsupported protocol "${scheme}".');
    }
    // Extended Xray transports and AmneziaWG parameters are parsed by the
    // sing-box-lx core selected in pubspec.yaml. Native config validation
    // remains authoritative for the exact profile fields.
    if (scheme != 'vmess' && scheme != 'ss' &&
        scheme != 'wireguard' && scheme != 'wg' &&
        uri.host.isEmpty) {
      throw Exception('Subscription contains a profile with no server hostname.');
    }
    count++;
  }
  if (count == 0) {
    throw Exception('Subscription contains no supported proxy profiles.');
  }
}

List<String> _parseConfigurationLinks(String body) {
  final links = <String>[];
  for (final line in const LineSplitter().convert(body)) {
    final value = line.trim();
    if (value.isEmpty || value.startsWith('#')) continue;
    final uri = Uri.tryParse(value);
    if (uri == null) continue;
    // Keep app imports identical to the protocols accepted by the panel.
    const supportedSchemes = ['vless','vmess','trojan','ss','socks','socks5','http','https'];
    if (supportedSchemes.contains(uri.scheme.toLowerCase())) links.add(value);
  }
  return links;
}

String _buildHttpOrSocksOutbound(String rawLink) {
  final uri = Uri.parse(rawLink);
  final scheme = uri.scheme.toLowerCase();
  if (!_isDirectProxyUri(uri)) throw Exception('Invalid HTTP or SOCKS proxy address.');
  final isHttp = scheme == 'http' || scheme == 'https';
  final outbound = <String, dynamic>{
    'type': isHttp ? 'http' : 'socks',
    'tag': 'fs-vpn-server',
    'server': uri.host,
    'server_port': uri.hasPort ? uri.port : (scheme == 'https' ? 443 : 80),
    if (scheme == 'https') 'tls': {'enabled': true},
  };
  if (uri.userInfo.isNotEmpty) {
    final parts = uri.userInfo.split(':');
    outbound['username'] = Uri.decodeComponent(parts.first);
    if (parts.length > 1) outbound['password'] = Uri.decodeComponent(parts.sublist(1).join(':'));
  }
  return jsonEncode(outbound);
}

String _prepareDirectProxyConfiguration(String body) {
  final links = _parseConfigurationLinks(body);
  if (links.length != 1) return body;
  final uri = Uri.tryParse(links.single);
  if (uri == null ||
      !['http', 'https', 'socks', 'socks5'].contains(uri.scheme.toLowerCase())) {
    return body;
  }
  return _buildHttpOrSocksOutbound(links.single);
}

String _serverRemark(String rawLink) {
  final uri = Uri.tryParse(rawLink);
  if (uri == null) return 'FS VPN Server';
  final fragment = uri.fragment.trim();
  if (fragment.isNotEmpty) { try { return Uri.decodeComponent(fragment); } catch (_) { return fragment; } }
  return uri.host.isNotEmpty ? uri.host : 'FS VPN Server';
}
Future<void> loadServerProfiles() async {
  await _ensureEngineInitialized();
  serverProfiles = await _engine.getServerConfigs();
  final prefs = await SharedPreferences.getInstance();
  selectedServerId ??= prefs.getString('fs_vpn_selected_server');
  if (selectedServerId != null &&
      !serverProfiles.any((server) => server.id == selectedServerId)) {
    selectedServerId = null;
    await prefs.remove('fs_vpn_selected_server');
  }
}

Future<void> selectServerProfile(String id) async {
  await _ensureEngineInitialized();
  SingBoxServerConfig? server;
  for (final item in serverProfiles) {
    if (item.id == id) {
      server = item;
      break;
    }
  }
  if (server == null) throw Exception('Selected server profile is no longer available. Refresh the subscription.');
  selectedServerId = id;
  final prefs = await SharedPreferences.getInstance();
  await prefs.setString('fs_vpn_selected_server', id);
  if (isConnected || isTunnelConnected) {
    statusMessage = 'SWITCHING SERVER...';
    isConnecting = true;
    isVerifying = false;
    isConnected = false;
    isTunnelConnected = false;
    downloadMB = 0;
    uploadMB = 0;
    trafficStatsAvailable = false;
    _loggedUnavailableTraffic = false;
    pingMs = 0;
    try {
      await _engine.connectToServer(server, requestPermission: true, waitUntilConnected: true);
      isVerifying = true;
      statusMessage = 'VERIFYING SERVER...';
      final verification = await _engine
          .pingCurrentServer()
          .timeout(const Duration(seconds: 12));
      if (!verification.success) {
        throw Exception('The selected server did not respond through the VPN tunnel.');
      }
      isTunnelConnected = true;
      isConnected = true;
      _startConnectionTimer();
      pingMs = verification.ping;
      statusMessage = 'CONNECTED';
      addLog('Switched to verified server profile: ${server.name} (${verification.ping} ms).');
    } catch (error) {
      try { await _engine.disconnect(); } catch (_) {}
      isConnected = false;
      isTunnelConnected = false;
      pingMs = 0;
      statusMessage = 'CONNECTION FAILED';
      addLog('Server switch failed verification: $error');
      rethrow;
    } finally {
      isVerifying = false;
      isConnecting = false;
    }
  } else {
    await _engine.setActiveServerConfig(id);
    addLog('Selected server profile: ${server.name}');
  }
}

Future<void> refreshServerLatency() async {
  await _ensureEngineInitialized();
  if (serverProfiles.isEmpty) await loadServerProfiles();
  serverLatencyMs.clear();
  final results = await _engine
      .pingServers(serverProfiles, concurrency: 4)
      .timeout(
        const Duration(seconds: 8),
        onTimeout: (sink) => sink.close(),
      )
      .toList();
  for (final result in results) {
    if (result.serverId != null && result.success) {
      serverLatencyMs[result.serverId!] = result.ping;
    }
  }
  addLog('Latency test completed for ${results.length} server profiles.');
}

Future<void> connectWithBestServer(List<SingBoxServerConfig> profiles) async {
  if (profiles.isEmpty) throw Exception('No supported server profiles were imported.');
  await refreshServerLatency();
  final best = profiles
      .where((server) => serverLatencyMs.containsKey(server.id))
      .toList()
    ..sort((a, b) => serverLatencyMs[a.id]!.compareTo(serverLatencyMs[b.id]!));
  if (best.isEmpty) throw Exception('No server responded to the latency test. Choose a server manually or retry.');
  await selectServerProfile(best.first.id);
}

void selectPlug(int index) {
  if (index >= 0 && index < plugs.length) {
    selectedPlugIndex = index;
    final plug = plugs[index];
    // Always replace the previous plug's URL, including when this plug
    // has no subscription configured. Never fall back to another network's URL.
    linkedSubUrl = plug.subscriptionUrl;
    serverName = plug.plugName;
    planName = plug.plugName;
    network = plug.network;
    hostNetwork = plug.hostNetwork;
    plugPin = plug.pin;
    // Profiles belong to one plug only. Clear them when the plug changes so
    // the UI cannot offer servers imported from the previous network.
    serverProfiles = [];
    selectedServerId = null;
    serverLatencyMs.clear();
    if (linkedSubUrl!.isEmpty) {
      addLog('Selected plug has no subscription URL configured in the panel.');
      statusMessage = 'PLUG CONFIGURATION MISSING';
    } else {
      statusMessage = 'SUBSCRIPTION READY';
      addLog('Selected plug: ${plug.plugName}. Its profiles will load from its own subscription.');
    }
  }
}
// Diagnostic only: this never decides whether the VPN is connected.
// It distinguishes a live proxy tunnel from working public internet and
// identifies when fast.com alone is unreachable.
Future<void> _diagnoseInternetReachability() async {
  try {
    final fast = await _httpClient
        .get(Uri.parse('https://www.fast.com/'))
        .timeout(const Duration(seconds: 7));
    if (fast.statusCode >= 200 && fast.statusCode < 400) {
      addLog('Internet check: fast.com responded through the VPN (HTTP ${fast.statusCode}).');
    } else {
      addLog('Internet check: fast.com returned HTTP ${fast.statusCode}; this site may be unavailable.');
    }
  } on TimeoutException {
    addLog('Internet check: fast.com timed out through the VPN.');
  } catch (error) {
    addLog('Internet check: fast.com could not be reached through the VPN: $error');
  }

  try {
    final general = await _httpClient
        .get(Uri.parse('https://www.google.com/generate_204'))
        .timeout(const Duration(seconds: 7));
    if (general.statusCode == 204) {
      addLog('Internet check: general HTTPS connectivity is working through the VPN.');
    } else {
      addLog('Internet check: general HTTPS probe returned HTTP ${general.statusCode}.');
    }
  } on TimeoutException {
    addLog('Internet check: general HTTPS connectivity timed out through the VPN.');
  } catch (error) {
    addLog('Internet check: general HTTPS connectivity failed through the VPN: $error');
  }
}

Future<void> connect() async {
  if (isConnecting || isConnected || isTunnelConnected) return;

  // Publish the connecting state before any network request so the UI does
  // not appear frozen while the account panel is being checked.
  isConnecting = true;
  isVerifying = false;
  isConnected = false;
  isTunnelConnected = false;
  pingMs = 0;
  statusMessage = 'CHECKING ACCOUNT...';
  addLog('Checking the active account with the panel...');

  try {
    // Refresh account status when reachable. If the panel is unavailable,
    // allow a previously activated, unexpired account to use its securely
    // cached subscription body instead of downloading it on every launch.
    await refreshFromPanel();
    if (!isLinked || linkedSubUrl == null || linkedSubUrl!.isEmpty) {
      throw Exception('No active plug is assigned to this device. Contact your seller.');
    }

    statusMessage = 'CONNECTING...';
    addLog('Preparing VPN connection...');
    await _ensureEngineInitialized();
    final prefs = await SharedPreferences.getInstance();
    final selectedPlug = plugs.isNotEmpty &&
            selectedPlugIndex >= 0 &&
            selectedPlugIndex < plugs.length
        ? plugs[selectedPlugIndex]
        : null;
    final cacheKey = selectedPlug == null
        ? 'fs_vpn_cached_subscription_legacy'
        : 'fs_vpn_cached_subscription_${selectedPlug.id}';
    String subscriptionBody;
    if (isPanelConnected) {
      final source = Uri.tryParse(linkedSubUrl!);
      final sourceScheme = source?.scheme.toUpperCase() ?? 'unknown';
      final sourceHost = source?.host ?? '';
      addLog(
        'Loading the assigned "$planName" plug configuration from '
        '$sourceScheme${sourceHost.isNotEmpty ? '://$sourceHost' : ''}.',
      );
      subscriptionBody = await _fetchSubscription(linkedSubUrl!);
      if (subscriptionBody.trim().isEmpty) {
        throw Exception('The subscription returned no configuration data.');
      }
      await prefs.setString(cacheKey, subscriptionBody);
      addLog('Subscription profile saved for future offline connection attempts.');
    } else {
      final expiry = DateTime.tryParse(expiresAt);
      if (expiry != null && DateTime.now().isAfter(expiry)) {
        _setExpired();
        throw Exception('Your saved subscription has expired. Connect online or contact your seller to renew it.');
      }
      subscriptionBody = prefs.getString(cacheKey) ?? '';
      if (subscriptionBody.trim().isEmpty) {
        throw Exception('No saved server profile is available. Connect once while online to download your subscription.');
      }
      addLog('Panel is offline. Using the previously downloaded subscription for this active, unexpired account.');
    }
    _validateSubscriptionBody(subscriptionBody);
    final body = _prepareDirectProxyConfiguration(subscriptionBody);

    addLog('Importing and validating subscription profiles...');
    final imported = await _engine.importServerConfigs(body);
    if (imported.isNotEmpty) {
      serverProfiles = imported;
      addLog('Connected using ${imported.length} profile(s) from the assigned plug subscription.');
      final prefs = await SharedPreferences.getInstance();
      final savedId = prefs.getString('fs_vpn_selected_server');
      selectedServerId = imported.any((server) => server.id == savedId)
          ? savedId
          : null;

      if (selectedServerId == null && autoSelectBestServer) {
        addLog('Testing authorised server profiles to select a responsive server...');
        // Bound the pre-connect scan so a large or partly unreachable
        // subscription cannot hold up connection startup indefinitely.
        final results = await _engine
            .pingServers(imported, concurrency: 4)
            .timeout(
              const Duration(seconds: 8),
              onTimeout: (sink) => sink.close(),
            )
            .toList();
        serverLatencyMs.clear();
        for (final result in results) {
          if (result.serverId != null && result.success) {
            serverLatencyMs[result.serverId!] = result.ping;
          }
        }
        final responsive = imported
            .where((server) => serverLatencyMs.containsKey(server.id))
            .toList()
          ..sort((a, b) => serverLatencyMs[a.id]!.compareTo(serverLatencyMs[b.id]!));
        if (responsive.isNotEmpty) selectedServerId = responsive.first.id;
      }

      if (selectedServerId == null) selectedServerId = imported.first.id;
      await _engine.setActiveServerConfig(selectedServerId);
      addLog('Imported ${imported.length} server profiles. Selected ${imported.firstWhere((server) => server.id == selectedServerId).name}.');
    } else {
      final generated = await _engine.buildConfig(body);
      await _engine.checkConfig(generated);
      addLog('Subscription configuration passed sing-box validation.');
    }

    addLog('Requesting Android VPN permission...');
    final permissionGranted = await _engine.hasVpnPermission();
    if (!permissionGranted) {
      final granted = await _engine.requestVpnPermission();
      if (!granted) throw Exception('VPN permission was denied.');
    }
    if (Platform.isAndroid && !await _engine.hasNotificationPermission()) {
      final notificationGranted = await _engine.requestNotificationPermission();
      if (!notificationGranted) {
        addLog('Notification permission was not granted. Android may hide the FS VPN notification from the notification drawer.');
      }
    }
    statusMessage = 'STARTING VPN TUNNEL...';
    addLog('Starting sing-box VPN tunnel...');
    if (imported.length > 1) {
      await _engine.connectToServers(
        imported,
        selectedId: selectedServerId,
        requestPermission: true,
        waitUntilConnected: true,
      );
    } else if (imported.length == 1) {
      await _engine.connectToServer(imported.first, requestPermission: true, waitUntilConnected: true);
    } else {
      await _engine.connect(body, requestPermission: true, waitUntilConnected: true);
    }
    // A started Android VPN interface is not proof that the remote VPS works.
    // Verify traffic through the selected sing-box outbound before showing CONNECTED.
    isVerifying = true;
    statusMessage = 'VERIFYING SERVER...';
    addLog('Android VPN interface started; verifying the selected server through the tunnel...');
    final verification = await _engine
        .pingCurrentServer()
        .timeout(const Duration(seconds: 12));
    if (!verification.success) {
      throw Exception(
        'The VPN interface started, but the selected server did not respond through the tunnel.',
      );
    }
    final initialStats = await _engine
        .getConnectionStats(timeout: const Duration(seconds: 3));
    trafficStatsAvailable = initialStats.trafficAvailable;
    downloadMB = initialStats.downloadTotal / (1024 * 1024);
    uploadMB = initialStats.uploadTotal / (1024 * 1024);
    if (dataLimitGB > 0 && !trafficStatsAvailable) {
      throw Exception(
        'This account has a data limit, but the VPN configuration does not provide traffic counters. Ask the panel administrator to fix the plug before connecting.',
      );
    }
    isTunnelConnected = true;
    isConnected = true;
    _startConnectionTimer();
    pingMs = verification.ping;
    statusMessage = 'CONNECTED';
    addLog('Server verified through the VPN tunnel (' + verification.ping.toString() + ' ms).');
    await sendHeartbeat();
    unawaited(_diagnoseInternetReachability());
  } catch (error) {
    try { await _engine.disconnect(); } catch (_) {}
    isConnected = false;
    isTunnelConnected = false;
    pingMs = 0;
    statusMessage = 'CONNECTION FAILED';
    addLog('Connection failed: $error');
    rethrow;
  } finally {
    isVerifying = false;
    isConnecting = false;
  }
}
Future<void> reconnect() async {
  if (!isLinked || isBlocked || isExpired) {
    throw Exception('An active subscription is required before reconnecting.');
  }
  if (isConnecting) return;
  addLog('Manual reconnect requested.');
  await disconnect();
  await Future<void>.delayed(const Duration(milliseconds: 700));
  await refreshFromPanel();
  if (!isLinked || isBlocked || isExpired) {
    throw Exception('The account is no longer active. Refresh your subscription with the panel administrator.');
  }
  await connect();
}

Future<void> refreshSubscription() async {
  if (!isLinked || linkedSubUrl == null || linkedSubUrl!.isEmpty) {
    throw Exception('No active subscription is linked to this device.');
  }
  final reconnectAfterRefresh = isConnected || isTunnelConnected;
  await _ensureEngineInitialized();
  addLog('Refreshing subscription profiles...');
  final subscriptionBody = await _fetchSubscription(linkedSubUrl!);
  // Apply the same protocol and payload checks used by first-time connection.
  // A malformed refresh must not replace the currently usable server list.
  _validateSubscriptionBody(subscriptionBody);
  final body = _prepareDirectProxyConfiguration(subscriptionBody);
  final imported = await _engine.importServerConfigs(body);
  // Never leave profiles from the previous plug visible after a refresh.
  serverProfiles = imported;
  serverLatencyMs.clear();
  if (imported.isEmpty) {
    selectedServerId = null;
    serverLatencyMs.clear();
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove('fs_vpn_selected_server');
    final config = await _engine.buildConfig(body);
    await _engine.checkConfig(config);
    addLog('Subscription configuration passed sing-box validation.');
    if (reconnectAfterRefresh) {
      // Raw JSON/config subscriptions also use the verified reconnect path.
      await disconnect();
      await connect();
    }
    return;
  }
  serverProfiles = imported;
  if (selectedServerId != null &&
      !serverProfiles.any((server) => server.id == selectedServerId)) {
    selectedServerId = null;
  }
  if (selectedServerId != null) {
    await _engine.setActiveServerConfig(selectedServerId);
  } else {
    selectedServerId = serverProfiles.first.id;
    await _engine.setActiveServerConfig(selectedServerId);
  }
  if (reconnectAfterRefresh) {
    // Reuse the normal verified connection path. Starting the engine again
    // must not silently mark the refreshed subscription as CONNECTED.
    await disconnect();
    await connect();
  }
  addLog('Subscription refreshed: ${serverProfiles.length} supported profiles imported.');
}

Future<void> disconnect() async {
  addLog('Stopping VPN tunnel...');
  try { await _ensureEngineInitialized(); await _engine.disconnect(); }
  catch (error) { addLog('VPN stop warning: $error'); }
  isConnected = false; isTunnelConnected = false; isConnecting = false; isVerifying = false; pingMs = 0;
  _stopConnectionTimer();
  statusMessage = 'DISCONNECTED';
  addLog('VPN disconnected');
  await sendHeartbeat();
}
Future<void> refreshFromPanel() async {
  // Serialize concurrent refreshes. Returning early here could let connect()
  // continue using an old isPanelConnected value instead of a fresh check.
  while (_refreshing) {
    await Future.delayed(const Duration(milliseconds: 100));
  }
  _refreshing = true;
  // Preserve the selected plug by its stable database ID. The panel may
  // reorder plugs (for example, putting the assigned plug first), so keeping
  // only the old list index could silently switch the subscription.
  final previousSelectedPlugId =
      plugs.isNotEmpty && selectedPlugIndex >= 0 && selectedPlugIndex < plugs.length
          ? plugs[selectedPlugIndex].id
          : null;
  try {
    final deviceId = await DeviceService.getDeviceId();
    final uri = Uri.parse('$panelApiUrl/api/client/profile').replace(queryParameters: {'device_id': deviceId});
    final response = await _httpClient.get(uri, headers: {'Accept': 'application/json'}).timeout(requestTimeout);
    if (response.statusCode == 404) {
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(_cachedProfileKey);
      await _clearCachedSubscriptions(prefs);
      _setInactive('NO ACTIVE PLUG');
      if (isConnected || isTunnelConnected) await disconnect();
      addLog('Panel confirmed that this device has no active account; any existing tunnel was stopped.');
      return;
    }
    if (response.statusCode != 200) {
       isPanelConnected = false;
       if (isLinked) statusMessage = 'OFFLINE - SAVED ACCOUNT';
       addLog('Panel returned HTTP ${response.statusCode}; saved account remains available if present.');
       return;
     }
    final decoded = jsonDecode(response.body);
    if (decoded is! Map<String, dynamic>) {
      isPanelConnected = false;
      if (isLinked) statusMessage = 'OFFLINE - SAVED ACCOUNT';
      if (isConnected || isTunnelConnected) await disconnect();
      addLog('Invalid profile response from panel; refusing cached authorization and stopping the existing tunnel.');
      return;
    }
    final data = decoded;
    isPanelConnected = true;
    final status = (data['status'] ?? '').toString().toLowerCase();
    if (status == 'active') {
      plugPin = (data['plug_pin'] ?? '').toString();
      final rawPlugs = data['plugs'];
      plugs = [];
      if (rawPlugs is List) {
        for (final item in rawPlugs) {
          if (item is Map<String, dynamic>) plugs.add(PlugInfo.fromJson(item));
        }
      }
      if (plugs.isNotEmpty) {
        final preservedIndex = previousSelectedPlugId == null
            ? -1
            : plugs.indexWhere((plug) => plug.id == previousSelectedPlugId);
        selectedPlugIndex = preservedIndex >= 0 ? preservedIndex : 0;
        final idx = selectedPlugIndex.clamp(0, plugs.length - 1);
        selectedPlugIndex = idx;
        final p = plugs[idx];
        // A selected plug must use only its own subscription. Never fall back
        // to a different plug or legacy account-level URL.
        linkedSubUrl = p.subscriptionUrl;
        if (linkedSubUrl!.isEmpty) {
          serverProfiles = [];
          selectedServerId = null;
          serverLatencyMs.clear();
          final prefs = await SharedPreferences.getInstance();
          await prefs.remove('fs_vpn_selected_server');
        }
        serverName = p.plugName.isNotEmpty ? p.plugName : (data['server_name'] ?? 'FS VPN Node').toString();
        planName = p.plugName.isNotEmpty ? p.plugName : (data['plan_name'] ?? 'Active Plug').toString();
        network = p.network.isNotEmpty ? p.network : (data['network'] ?? 'Unknown').toString();
        hostNetwork = p.hostNetwork.isNotEmpty ? p.hostNetwork : network;
      } else {
        linkedSubUrl = (data['subscription_url'] ?? '').toString();
        serverName = (data['server_name'] ?? 'FS VPN Node').toString();
        planName = (data['plan_name'] ?? 'Active Plug').toString();
        network = (data['network'] ?? 'Unknown').toString();
        hostNetwork = (data['host_network'] ?? network).toString();
      }
      validUntil = (data['valid_until'] ?? '').toString();
      expiresAt = (data['expires_at'] ?? '').toString();
      accountType = (data['account_type'] ?? 'subscription').toString();
      daysLeft = (data['days_left'] ?? '').toString();
      dataLimitGB = _toDouble(data['data_limit_gb']);
      dataUsedGB = _toDouble(data['data_used_gb']);
      isLinked = linkedSubUrl != null && linkedSubUrl!.isNotEmpty;
      isBlocked = false; isExpired = false; statusMessage = '';
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_cachedProfileKey, jsonEncode(data));
      addLog('Account profile refreshed and saved for offline app access.');
    } else if (status == 'blocked') {
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(_cachedProfileKey);
      await _clearCachedSubscriptions(prefs);
      _setBlocked();
      if (isConnected) await disconnect();
    } else if (status == 'expired') {
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(_cachedProfileKey);
      await _clearCachedSubscriptions(prefs);
      _setExpired();
      if (isConnected) await disconnect();
    } else {
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(_cachedProfileKey);
      await _clearCachedSubscriptions(prefs);
      _setInactive('NO ACTIVE PLUG');
      if (isConnected) await disconnect();
    }
    await fetchAnnouncements();
  } on TimeoutException {
    isPanelConnected = false;
    if (isLinked) statusMessage = 'OFFLINE - SAVED ACCOUNT';
    addLog('Panel connection timed out. Saved account remains available offline.');
  } catch (error) {
    isPanelConnected = false;
    if (isLinked) statusMessage = 'OFFLINE - SAVED ACCOUNT';
    addLog('Profile refresh failed; saved account remains available: $error');
  }
  finally { _refreshing = false; }
}  double _toDouble(dynamic value) { if (value is num) return value.toDouble(); return double.tryParse(value?.toString() ?? '') ?? 0; }
  void _setInactive(String message) {
    isLinked = false;
    isBlocked = false;
    isExpired = false;
    isPanelConnected = true;
    statusMessage = message;
    linkedSubUrl = null;
    plugs = [];
    plugPin = '';
    serverProfiles = [];
    selectedServerId = null;
    serverLatencyMs.clear();
    serverName = '';
    planName = '';
    network = '';
    hostNetwork = '';
  }
  void _setBlocked() { isLinked = false; isBlocked = true; isExpired = false; statusMessage = 'BLOCKED'; }
  void _setExpired() { isLinked = false; isBlocked = false; isExpired = true; statusMessage = 'RENEW UR PLUG'; }

  Future<void> fetchAnnouncements() async {
    try {
      final response = await _httpClient.get(Uri.parse('$panelApiUrl/api/client/announcements')).timeout(requestTimeout);
      if (response.statusCode != 200) return;
      final decoded = jsonDecode(response.body);
      if (decoded is! List) return;
      final now = DateTime.now();
      final results = <Announcement>[];
      for (final item in decoded) {
        if (item is! Map) continue;
        final rawDate = (item['date'] ?? '').toString();
        final date = DateTime.tryParse(rawDate);
        if (date != null) { final age = now.difference(date).inHours; if (age >= 5) continue; }
        results.add(Announcement(title: (item['title'] ?? 'From The Owner').toString(), body: (item['body'] ?? '').toString(), date: rawDate));
      }
      announcements = results;
    } catch (error) { addLog('Announcements unavailable: $error'); }
  }
  Future<void> sendHeartbeat() async {
      if (_heartbeatInFlight || !isLinked || !isPanelConnected) return;
      _heartbeatInFlight = true;
    try {
        if (isConnected) {
          try {
            final stats = await _engine.getConnectionStats(
              timeout: const Duration(seconds: 3),
            );
            trafficStatsAvailable = stats.trafficAvailable;
            downloadMB = stats.downloadTotal / (1024 * 1024);
            uploadMB = stats.uploadTotal / (1024 * 1024);
          } catch (error) {
            addLog('Could not read current VPN traffic counters: $error');
          }
        }
      final deviceId = await DeviceService.getDeviceId();
      final response = await _httpClient.post(Uri.parse('$panelApiUrl/api/client/heartbeat'),
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode({
          'device_id': deviceId,
          'down_mb': downloadMB,
            'up_mb': uploadMB,
            'connected': isConnected && isTunnelConnected,
            'traffic_available': trafficStatsAvailable
        })
      ).timeout(requestTimeout);
      if (response.statusCode == 403) {
        addLog('Panel rejected heartbeat; checking subscription status immediately.');
        await refreshFromPanel();
      } else if (response.statusCode != 200) {
        addLog('Heartbeat rejected by panel: HTTP ${response.statusCode}');
        } else {
          final decoded = jsonDecode(response.body);
          if (decoded is Map<String, dynamic>) {
            dataUsedGB = _toDouble(decoded['data_used_gb']);
            dataLimitGB = _toDouble(decoded['data_limit_gb']);
            if (decoded['traffic_available'] == false && !_loggedUnavailableTraffic) {
              addLog('Tunnel traffic counters are unavailable; usage cannot be metered for this configuration.');
              _loggedUnavailableTraffic = true;
            }
          } else {
            addLog('Heartbeat returned an invalid response.');
          }
      }
      } catch (error) { addLog('Heartbeat unavailable: $error'); }
      finally { _heartbeatInFlight = false; }
  }
  Future<bool> sendClientMessage(String message) async {
    try {
      final deviceId = await DeviceService.getDeviceId();
      final response = await _httpClient.post(Uri.parse('$panelApiUrl/api/client/message'),
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode({'device_id': deviceId, 'text': message})
      ).timeout(requestTimeout);
      return response.statusCode == 200;
    } catch (error) { addLog('Message could not be sent: $error'); return false; }
  }
  Future<Map<String, dynamic>> redeemTrialCode(String code) async {
    final normalized = code.trim().toUpperCase();
    if (!RegExp(r'^[A-F0-9]{12}$').hasMatch(normalized)) {
      throw Exception('Enter the 12-character trial code.');
    }
    final deviceId = await DeviceService.getDeviceId();
    final response = await _httpClient.post(
      Uri.parse('$panelApiUrl/api/client/redeem-trial'),
      headers: {'Content-Type': 'application/json', 'Accept': 'application/json'},
      body: jsonEncode({'device_id': deviceId, 'code': normalized}),
    ).timeout(requestTimeout);
    final decoded = jsonDecode(response.body);
    if (decoded is! Map<String, dynamic>) {
      throw Exception('The panel returned an invalid response.');
    }
    if (response.statusCode != 200 || decoded['ok'] != true) {
      throw Exception((decoded['error'] ?? 'Trial code redemption failed.').toString());
    }
    await refreshFromPanel();
    return decoded;
  }

  Future<Map<String, dynamic>?> checkForUpdate() async {
    try {
      final info = await PackageInfo.fromPlatform();
      final installedBuild = int.tryParse(info.buildNumber) ?? 0;
      addLog('Installed version: ${info.version} (build ${info.buildNumber})');
      final manifestUris = [
        Uri.parse('$panelApiUrl/api/client/update'),
        Uri.parse(
          'https://raw.githubusercontent.com/magabemack47-spec/FSVPN/main/update.json',
        ),
      ];
      for (final sourceUri in manifestUris) {
        final manifestUri = sourceUri.replace(queryParameters: {
          'cache_bust': DateTime.now().millisecondsSinceEpoch.toString(),
        });
        try {
          final response = await _httpClient.get(manifestUri, headers: {
            'Accept': 'application/json',
            'Cache-Control': 'no-cache',
            'Pragma': 'no-cache',
          }).timeout(requestTimeout);
          if (response.statusCode != 200) {
            addLog(
              'Update source ${sourceUri.host} returned HTTP ${response.statusCode}.',
            );
            continue;
          }
          final decoded = jsonDecode(response.body);
          if (decoded is! Map<String, dynamic>) {
            addLog('Update manifest from ${sourceUri.host} has an invalid format.');
            continue;
          }
          final latestBuild =
              int.tryParse(decoded['latest_build']?.toString() ?? '') ?? 0;
          final minimumBuild =
              int.tryParse(decoded['minimum_supported_build']?.toString() ?? '') ??
                  0;
          final apkUrl = (decoded['apk_url'] ?? '').toString();
          final releasePage = (decoded['release_page'] ?? '').toString();
          final checksum = (decoded['sha256'] ?? '').toString().toLowerCase();
          final apkUri = Uri.tryParse(apkUrl);
          final releaseUri = Uri.tryParse(releasePage);
          if (latestBuild <= 0 ||
              minimumBuild < 0 ||
              minimumBuild > latestBuild ||
              apkUri == null ||
              apkUri.scheme != 'https' ||
              apkUri.host.toLowerCase() != 'github.com' ||
              !apkUri.path.contains('/releases/download/') ||
              releaseUri == null ||
              releaseUri.scheme != 'https' ||
              releaseUri.host.toLowerCase() != 'github.com' ||
              !releaseUri.path.contains('/releases/') ||
              !RegExp(r'^[a-f0-9]{64}$').hasMatch(checksum)) {
            addLog('Update manifest from ${sourceUri.host} is invalid.');
            continue;
          }
          if (latestBuild <= installedBuild) {
            addLog('No newer build found at ${sourceUri.host}.');
            continue;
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
            'sha256': checksum,
            'update_required': installedBuild < minimumBuild,
          };
        } catch (error) {
          addLog('Update source ${sourceUri.host} unavailable: $error');
        }
      }
      addLog('No newer update was found on the available update sources.');
      return null;
    } catch (error) {
      addLog('Update check unavailable: $error');
      return null;
    }
  }

  Future<void> openUpdateUrl(
    String url, {
    required String expectedSha256,
    required void Function(int received, int total) onProgress,
  }) async {
    final uri = Uri.tryParse(url);
    if (uri == null ||
        uri.scheme != 'https' ||
        uri.host.toLowerCase() != 'github.com' ||
        !uri.path.contains('/releases/download/') ||
        !RegExp(r'^[a-f0-9]{64}$').hasMatch(expectedSha256.toLowerCase())) {
      throw Exception('Invalid update URL or checksum.');
    }

    addLog('Downloading FS VPN update...');
    final client = http.Client();
    final directory = await getTemporaryDirectory();
    final apkFile = File('${directory.path}/fs_vpn_update.apk');
    try {
      if (await apkFile.exists()) await apkFile.delete();
      final request = http.Request('GET', uri)
        ..headers.addAll({
          'Accept': 'application/vnd.android.package-archive, */*',
          'User-Agent': 'FS-VPN-Android',
        });
      final streamed = await client.send(request).timeout(const Duration(minutes: 8));
      final finalRequest = streamed.request;
      if (finalRequest == null) {
        throw Exception('Unable to verify the final update download URL.');
      }
      final finalUri = finalRequest.url;
      const allowedDownloadHosts = {
        'github.com',
        'release-assets.githubusercontent.com',
        'objects.githubusercontent.com',
      };
      if (finalUri.scheme != 'https' ||
          !allowedDownloadHosts.contains(finalUri.host.toLowerCase())) {
        throw Exception('Update download redirected to an untrusted host.');
      }
      if (streamed.statusCode != 200) {
        throw Exception('APK download failed. HTTP ${streamed.statusCode}.');
      }
      final expectedLength = streamed.contentLength ?? -1;
      var received = 0;
      final sink = apkFile.openWrite();
      try {
        await for (final chunk in streamed.stream.timeout(const Duration(minutes: 3))) {
          sink.add(chunk);
          received += chunk.length;
          onProgress(received, expectedLength);
        }
        await sink.flush();
      } finally {
        await sink.close();
      }
      if (received < 4 || (expectedLength > 0 && received != expectedLength)) {
        throw Exception('APK download incomplete.');
      }
      final file = await apkFile.open();
      final header = await file.read(4);
      await file.close();
      if (header.length < 4 || header[0] != 0x50 || header[1] != 0x4B) {
        throw Exception('Downloaded file is not a valid APK archive.');
      }
      final digest = await sha256.bind(apkFile.openRead()).first;
      if (digest.toString().toLowerCase() != expectedSha256.toLowerCase()) {
        throw Exception('APK checksum verification failed.');
      }
      addLog('APK downloaded and checksum verified.');
      await InstallApk().installApk(apkFile.path);
      addLog('Android installation confirmation opened.');
    } catch (error) {
      addLog('Update download/install failed: $error');
      if (await apkFile.exists()) await apkFile.delete();
      rethrow;
    } finally {
      client.close();
    }
  }
}

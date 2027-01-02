import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:url_launcher/url_launcher.dart';
import 'package:package_info_plus/package_info_plus.dart';

import '../theme/app_colors.dart';
import '../services/vpn_service.dart';
import '../services/device_service.dart';

class SettingsScreen extends StatefulWidget {
  final VpnService vpnService;

  const SettingsScreen({
    super.key,
    required this.vpnService,
  });

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  String _deviceId = 'Loading...';
  String _appVersion = 'Loading...';
  bool _loadingDevice = true;
  bool _checkingUpdates = false;
  bool _refreshingSubscription = false;
  String _socialGroupLink = '';
  String _socialChannelLink = 'https://whatsapp.com/channel/0029VbEfPIoElagsKajjIe3M';

  @override
  void initState() {
    super.initState();
    _loadDeviceId();
    _loadAppVersion();
    _loadSocialLinks();
  }

  Future<void> _loadDeviceId() async {
    try {
      final id = await DeviceService.getDeviceId();

      if (!mounted) return;

      setState(() {
        _deviceId = id;
        _loadingDevice = false;
      });
    } catch (_) {
      if (!mounted) return;

      setState(() {
        _deviceId = 'Unable to load Device ID';
        _loadingDevice = false;
      });
    }
  }

  Future<void> _loadAppVersion() async {
    try {
      final info = await PackageInfo.fromPlatform();

      if (!mounted) return;

      setState(() {
        _appVersion = '${info.version} (${info.buildNumber})';
      });
    } catch (_) {
      if (!mounted) return;

      setState(() {
        _appVersion = 'Version unavailable';
      });
    }
  }

  String _expiryDateLabel() {
    final raw = widget.vpnService.expiresAt.isNotEmpty
        ? widget.vpnService.expiresAt
        : widget.vpnService.validUntil;
    final parsed = DateTime.tryParse(raw)?.toLocal();
    if (parsed == null) return raw.isEmpty ? 'Not provided by panel' : raw;
    String two(int value) => value.toString().padLeft(2, '0');
    return '${parsed.year}-${two(parsed.month)}-${two(parsed.day)} '
        '${two(parsed.hour)}:${two(parsed.minute)}';
  }

  String _expiryCountdown() {
    final raw = widget.vpnService.expiresAt.isNotEmpty
        ? widget.vpnService.expiresAt
        : widget.vpnService.validUntil;
    final parsed = DateTime.tryParse(raw);
    if (parsed == null) return 'Expiry countdown unavailable';
    final remaining = parsed.toLocal().difference(DateTime.now());
    if (remaining.isNegative || remaining.inSeconds == 0) return 'Expired';
    if (remaining.inDays > 0) {
      return '${remaining.inDays} day(s) remaining';
    }
    if (remaining.inHours > 0) {
      return '${remaining.inHours} hour(s) remaining';
    }
    return '${remaining.inMinutes.clamp(1, 59)} minute(s) remaining';
  }

  void _showMessage(String message) {
    if (!mounted) return;

    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(message),
        backgroundColor: AppColors.deepBlue,
        behavior: SnackBarBehavior.floating,
      ),
    );
  }

  Future<void> _copyDeviceId() async {
    if (_deviceId == 'Loading...' ||
        _deviceId == 'Unable to load Device ID') {
      _showMessage('Device ID is not available.');
      return;
    }

    await Clipboard.setData(
      ClipboardData(text: _deviceId),
    );

    _showMessage('Device ID copied successfully.');
  }

  Future<void> _manageDns() async {
    final controller = TextEditingController();
    var saving = false;
    var dnsMode = 'automatic';
    try {
      final current = await widget.vpnService.getDnsServers();
      controller.text = current.join('\\n');
      if (current.isNotEmpty) {
        dnsMode = current.every((server) {
          final scheme = Uri.tryParse(server)?.scheme.toLowerCase() ?? '';
          return {'tls', 'dot', 'https', 'doh', 'quic', 'doq', 'h3', 'http3'}.contains(scheme);
        }) ? 'encrypted' : 'custom';
      }
    } catch (error) {
      _showMessage('Could not load DNS settings: $error');
      controller.dispose();
      return;
    }
    if (!mounted) {
      controller.dispose();
      return;
    }
    await showDialog(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (context, setDialogState) => AlertDialog(
          title: const Text('DNS SETTINGS'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                DropdownButtonFormField<String>(
                  value: dnsMode,
                  decoration: const InputDecoration(
                    labelText: 'DNS mode',
                    border: OutlineInputBorder(),
                  ),
                  items: const [
                    DropdownMenuItem(value: 'automatic', child: Text('Automatic (recommended)')),
                    DropdownMenuItem(value: 'custom', child: Text('Custom DNS')),
                    DropdownMenuItem(value: 'encrypted', child: Text('Encrypted DNS only')),
                  ],
                  onChanged: saving ? null : (value) {
                    if (value != null) setDialogState(() => dnsMode = value);
                  },
                ),
                const SizedBox(height: 12),
                Text(
                  dnsMode == 'automatic'
                      ? 'Uses the built-in sing-box DNS defaults. The remote resolver uses encrypted DNS through the VPN tunnel.'
                      : dnsMode == 'encrypted'
                          ? 'Enter only encrypted DNS URLs: HTTPS/DoH, TLS/DoT, QUIC/DoQ or HTTP/3.'
                          : 'Enter remote DNS server IP addresses or supported DNS URLs, one per line. Remote DNS is routed through the VPN.',
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: controller,
                  enabled: dnsMode != 'automatic' && !saving,
                  minLines: 2,
                  maxLines: 5,
                  autocorrect: false,
                  decoration: InputDecoration(
                    hintText: dnsMode == 'encrypted'
                        ? 'https://1.1.1.1/dns-query'
                        : '1.1.1.1 or https://1.1.1.1/dns-query',
                    border: const OutlineInputBorder(),
                  ),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: saving ? null : () => Navigator.pop(dialogContext),
              child: const Text('CANCEL'),
            ),
            ElevatedButton(
              onPressed: saving ? null : () async {
                setDialogState(() => saving = true);
                try {
                  final servers = dnsMode == 'automatic'
                      ? <String>[]
                      : controller.text
                          .split(RegExp(r'[\\n,]+'))
                          .map((value) => value.trim())
                          .where((value) => value.isNotEmpty)
                          .toList();
                  if (dnsMode != 'automatic' && servers.isEmpty) {
                    throw Exception('Enter at least one DNS server.');
                  }
                  if (dnsMode == 'encrypted' && servers.any((server) {
                    final scheme = Uri.tryParse(server)?.scheme.toLowerCase() ?? '';
                    return !{'tls', 'dot', 'https', 'doh', 'quic', 'doq', 'h3', 'http3'}.contains(scheme);
                  })) {
                    throw Exception('Encrypted DNS mode accepts only HTTPS/DoH, TLS/DoT, QUIC/DoQ or HTTP/3 URLs.');
                  }
                  await widget.vpnService.setDnsServers(servers);
                  if (dialogContext.mounted) Navigator.pop(dialogContext);
                  _showMessage(dnsMode == 'automatic'
                      ? 'Automatic DNS restored.'
                      : dnsMode == 'encrypted'
                          ? 'Encrypted DNS saved.'
                          : 'Custom DNS saved.');
                } catch (error) {
                  if (dialogContext.mounted) {
                    setDialogState(() => saving = false);
                    _showMessage('DNS settings rejected: $error');
                  }
                }
              },
              child: Text(saving ? 'SAVING...' : 'SAVE DNS'),
            ),
          ],
        ),
      ),
    );
    controller.dispose();
  }

  void _showDialog(String title, String body) {
    showDialog(
      context: context,
      builder: (dialogContext) => AlertDialog(
        backgroundColor: Colors.white,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(20),
        ),
        title: Text(
          title,
          style: const TextStyle(
            fontWeight: FontWeight.w900,
            color: AppColors.textDark,
          ),
        ),
        content: SingleChildScrollView(
          child: Text(
            body,
            style: const TextStyle(
              color: AppColors.textMuted,
              height: 1.5,
            ),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext),
            child: const Text('CLOSE'),
          ),
        ],
      ),
    );
  }

  Future<void> _enterTrialCode() async {
    final controller = TextEditingController();
    var submitting = false;
    await showDialog(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (context, setDialogState) => AlertDialog(
          title: const Text('ENTER TRIAL CODE'),
          content: TextField(
            controller: controller,
            textCapitalization: TextCapitalization.characters,
            decoration: const InputDecoration(
              hintText: 'Enter your trial code',
              border: OutlineInputBorder(),
            ),
          ),
          actions: [
            TextButton(
              onPressed: submitting ? null : () => Navigator.pop(dialogContext),
              child: const Text('CANCEL'),
            ),
            ElevatedButton(
              onPressed: submitting
                  ? null
                  : () async {
                      if (controller.text.trim().isEmpty) {
                        _showMessage('Enter a trial code first.');
                        return;
                      }
                      setDialogState(() => submitting = true);
                      try {
                        final result = await widget.vpnService.redeemTrialCode(controller.text);
                        if (!dialogContext.mounted) return;
                        Navigator.pop(dialogContext);
                        _showMessage('Trial activated for ${result['network']}. Refreshing your account.');
                      } catch (error) {
                        if (dialogContext.mounted) {
                          setDialogState(() => submitting = false);
                          _showMessage('Trial code rejected: $error');
                        }
                      }
                    },
              child: Text(submitting ? 'REDEEMING...' : 'REDEEM'),
            ),
          ],
        ),
      ),
    );
    controller.dispose();
  }

  Future<void> _checkForUpdates() async {
    if (_checkingUpdates) return;

    setState(() {
      _checkingUpdates = true;
    });

    try {
      final update = await widget.vpnService.checkForUpdate();

      if (!mounted) return;

      if (update == null) {
        _showMessage(
          'No update was found, or the update service is unavailable. '
          'Check your internet connection and try again.',
        );
        return;
      }

      _showUpdateDialog(update);
    } catch (error) {
      if (mounted) {
        _showMessage('Update check failed: $error');
      }
    } finally {
      if (mounted) {
        setState(() {
          _checkingUpdates = false;
        });
      }
    }
  }

  void _showUpdateDialog(Map<String, dynamic> update) {
    final version = update['latest_version']?.toString() ?? 'Unknown';
    final build = update['latest_build']?.toString() ?? '';
    final notes = update['release_notes']?.toString() ?? '';
    final apkUrl = update['apk_url']?.toString() ?? '';
    final checksum = update['sha256']?.toString() ?? '';
    final required = update['update_required'] == true;

    showDialog(
      context: context,
      barrierDismissible: !required,
      builder: (dialogContext) {
        var downloading = false;
        var received = 0;
        var total = -1;
        return StatefulBuilder(
          builder: (context, setDialogState) => AlertDialog(
            backgroundColor: Colors.white,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(20),
            ),
            title: Text(
              required ? 'UPDATE REQUIRED' : 'UPDATE AVAILABLE',
              style: const TextStyle(
                color: AppColors.deepBlue,
                fontWeight: FontWeight.w900,
              ),
            ),
            content: SingleChildScrollView(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text('FS VPN $version',
                    style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w900, color: AppColors.textDark)),
                  if (build.isNotEmpty) ...[
                    const SizedBox(height: 5),
                    Text('Build $build', style: const TextStyle(color: AppColors.textMuted)),
                  ],
                  const SizedBox(height: 15),
                  const Text('RELEASE NOTES',
                    style: TextStyle(fontWeight: FontWeight.w900, color: AppColors.textDark)),
                  const SizedBox(height: 6),
                  Text(notes.isEmpty ? 'No release notes provided.' : notes,
                    style: const TextStyle(color: AppColors.textMuted, height: 1.5)),
                  if (required) ...[
                    const SizedBox(height: 15),
                    const Text('This version is below the minimum supported build. Please update to continue.',
                      style: TextStyle(color: Colors.red, fontWeight: FontWeight.w600)),
                  ],
                  if (downloading) ...[
                    const SizedBox(height: 18),
                    LinearProgressIndicator(
                      value: total > 0 ? (received / total).clamp(0.0, 1.0) : null,
                      color: AppColors.deepBlue,
                    ),
                    const SizedBox(height: 8),
                    Text(
                      total > 0
                          ? 'Downloading ' + (received / 1048576).toStringAsFixed(1) + ' / ' + (total / 1048576).toStringAsFixed(1) + ' MB'
                          : 'Downloading ' + (received / 1048576).toStringAsFixed(1) + ' MB',
                      style: const TextStyle(color: AppColors.textMuted, fontSize: 12),
                    ),
                  ],
                ],
              ),
            ),
            actions: [
              if (!required)
                TextButton(
                  onPressed: downloading ? null : () => Navigator.pop(dialogContext),
                  child: const Text('LATER'),
                ),
              ElevatedButton(
                style: ElevatedButton.styleFrom(backgroundColor: AppColors.deepBlue, foregroundColor: Colors.white),
                onPressed: downloading || apkUrl.isEmpty || checksum.length != 64
                    ? null
                    : () async {
                        setDialogState(() => downloading = true);
                        try {
                          await widget.vpnService.openUpdateUrl(
                            apkUrl,
                            expectedSha256: checksum,
                            onProgress: (done, length) {
                              if (!dialogContext.mounted) return;
                              setDialogState(() {
                                received = done;
                                total = length;
                              });
                            },
                          );
                          if (dialogContext.mounted) Navigator.pop(dialogContext);
                          _showMessage('Android installer opened. Approve the update to continue.');
                        } catch (error) {
                          if (dialogContext.mounted) setDialogState(() => downloading = false);
                          _showMessage('Could not download or verify update: $error');
                        }
                      },
                child: Text(downloading ? 'DOWNLOADING...' : 'DOWNLOAD UPDATE'),
              ),
            ],
          ),
        );
      },
    );
  }

  Future<void> _loadSocialLinks() async {
    try {
      final response = await http
          .get(Uri.parse('${VpnService.panelApiUrl}/api/client/social-links'))
          .timeout(const Duration(seconds: 10));
      if (response.statusCode != 200) return;
      final data = jsonDecode(response.body);
      if (data is! Map<String, dynamic>) return;
      if (!mounted) return;
      setState(() {
        _socialGroupLink = _safeWhatsAppLink(data['group_link']?.toString(), 'group');
        _socialChannelLink = _safeWhatsAppLink(data['channel_link']?.toString(), 'channel');
      });
    } catch (_) {
      // Keep the bundled channel link available if the panel is temporarily offline.
    }
  }

  String _safeWhatsAppLink(String? value, String kind) {
    final uri = Uri.tryParse((value ?? '').trim());
    if (uri == null || uri.scheme != 'https') return '';
    final host = uri.host.toLowerCase();
    if (kind == 'group' &&
        host == 'chat.whatsapp.com' &&
        uri.path.length > 1) {
      return uri.toString();
    }
    if (kind == 'channel' &&
        (host == 'whatsapp.com' || host == 'www.whatsapp.com') &&
        uri.path.startsWith('/channel/') &&
        uri.path.length > 9) {
      return uri.toString();
    }
    return '';
  }

  Future<void> _openSocialLink(String url, String label) async {
    final uri = Uri.tryParse(url);
    if (uri == null || !await launchUrl(uri, mode: LaunchMode.externalApplication)) {
      _showMessage('Could not open the $label link.');
    }
  }

  Future<void> _openVpnInformation() async {
    try {
      await widget.vpnService.openVpnSafetySettings();
    } catch (error) {
      _showMessage('Could not open Android VPN settings: $error');
    }
  }

  Future<void> _refreshSubscription() async {
    if (_refreshingSubscription) return;
    setState(() => _refreshingSubscription = true);
    try {
      await widget.vpnService.refreshSubscription();
      await widget.vpnService.loadServerProfiles();
      _showMessage('Subscription refreshed.');
    } catch (error) {
      _showMessage('Subscription refresh failed: $error');
    } finally {
      if (mounted) setState(() => _refreshingSubscription = false);
    }
  }

  void _openHotspotSettings() {
    _showDialog(
      'HOTSPOT & TETHERING',
      'Use your Android Settings to manage hotspot and tethering.\n\n'
          'Sharing VPN traffic through a hotspot depends on Android '
          'and device support. FS VPN does not claim to enable '
          'Root or Proxy tethering automatically.',
    );
  }

  Widget _sectionTitle(String title) {
    return Padding(
      padding: const EdgeInsets.only(
        top: 18,
        bottom: 10,
      ),
      child: Text(
        title,
        style: const TextStyle(
          fontSize: 12,
          fontWeight: FontWeight.w900,
          letterSpacing: 1.2,
          color: AppColors.textMuted,
        ),
      ),
    );
  }  @override
  Widget build(BuildContext context) {
    return SingleChildScrollView(
      padding: const EdgeInsets.all(18),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text(
            'SETTINGS',
            style: TextStyle(
              fontSize: 26,
              fontWeight: FontWeight.w900,
              color: AppColors.textDark,
            ),
          ),
          const SizedBox(height: 5),
          const Text(
            'Manage and customize your FS VPN application.',
            style: TextStyle(
              color: AppColors.textMuted,
              fontSize: 13,
            ),
          ),

          _sectionTitle('DEVICE'),

          InkWell(
            onTap: _copyDeviceId,
            borderRadius: BorderRadius.circular(17),
            child: _tile(
              Icons.fingerprint_rounded,
              'DEVICE ID',
              _loadingDevice
                  ? 'Loading your device identifier...'
                  : 'Tap to copy\n$_deviceId',
              highlight: true,
            ),
          ),

          if (widget.vpnService.isLinked ||
              widget.vpnService.expiresAt.isNotEmpty ||
              widget.vpnService.validUntil.isNotEmpty) ...[
            _sectionTitle('ACCOUNT & EXPIRY'),
            Container(
              width: double.infinity,
              margin: const EdgeInsets.only(bottom: 12),
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                color: AppColors.cardWhite,
                borderRadius: BorderRadius.circular(17),
                border: Border.all(color: AppColors.brandBlue.withOpacity(0.35)),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    widget.vpnService.accountType.toUpperCase() == 'TRIAL'
                        ? 'TRIAL ACCOUNT'
                        : 'SUBSCRIPTION ACCOUNT',
                    style: const TextStyle(
                      color: AppColors.brandBlue,
                      fontWeight: FontWeight.w900,
                      fontSize: 13,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    'Expires: ${_expiryDateLabel()}',
                    style: const TextStyle(
                      color: AppColors.textDark,
                      fontWeight: FontWeight.w700,
                      fontSize: 13,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    _expiryCountdown(),
                    style: const TextStyle(
                      color: AppColors.textMuted,
                      fontSize: 12,
                    ),
                  ),
                ],
              ),
            ),
          ],

          _sectionTitle('TRIAL ACCESS'),

          InkWell(
            onTap: _enterTrialCode,
            borderRadius: BorderRadius.circular(17),
            child: _tile(
              Icons.card_giftcard_rounded,
              'ENTER TRIAL CODE',
              'Redeem a valid code to activate a trial on this device',
            ),
          ),

          _sectionTitle('CONNECTION'),

          InkWell(
            onTap: _refreshingSubscription ? null : _refreshSubscription,
            borderRadius: BorderRadius.circular(17),
            child: _tile(
              Icons.sync_rounded,
              'REFRESH SUBSCRIPTION',
              _refreshingSubscription
                  ? 'Refreshing your authorised server profiles...'
                  : 'Update your authorised server profiles',
            ),
          ),

          InkWell(
            onTap: _manageDns,
            borderRadius: BorderRadius.circular(17),
            child: _tile(
              Icons.dns_outlined,
              'DNS SETTINGS',
              'Use default DNS or configure custom and encrypted DNS servers',
            ),
          ),

          InkWell(
            onTap: _openVpnInformation,
            borderRadius: BorderRadius.circular(17),
            child: _tile(
              Icons.shield_outlined,
              'ANDROID VPN SETTINGS',
              'Open Android VPN controls and review Always-on VPN / block-without-VPN options',
            ),
          ),

          InkWell(
            onTap: _openHotspotSettings,
            borderRadius: BorderRadius.circular(17),
            child: _tile(
              Icons.wifi_tethering_rounded,
              'HOTSPOT & TETHERING',
              'Hotspot information and compatibility',
            ),
          ),

          _sectionTitle('JOIN SOCIAL'),

          if (_socialGroupLink.isNotEmpty)
            InkWell(
              onTap: () => _openSocialLink(_socialGroupLink, 'WhatsApp Group'),
              borderRadius: BorderRadius.circular(17),
              child: _tile(
                Icons.groups_rounded,
                'JOIN WHATSAPP GROUP',
                'Join the FS VPN community group',
              ),
            ),

          if (_socialChannelLink.isNotEmpty)
            InkWell(
              onTap: () => _openSocialLink(_socialChannelLink, 'WhatsApp Channel'),
              borderRadius: BorderRadius.circular(17),
              child: _tile(
                Icons.campaign_outlined,
                'FOLLOW WHATSAPP CHANNEL',
                'Follow FS VPN announcements and updates',
              ),
            ),

          _sectionTitle('APP PREFERENCES'),

          Container(
            margin: const EdgeInsets.only(bottom: 12),
            padding: const EdgeInsets.all(15),
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(17),
            ),
            child: Row(
              children: [
                const Icon(
                  Icons.autorenew_rounded,
                  color: AppColors.brandBlue,
                  size: 23,
                ),
                const SizedBox(width: 13),
                const Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'AUTO CONNECT',
                        style: TextStyle(
                          fontWeight: FontWeight.w900,
                          color: AppColors.textDark,
                        ),
                      ),
                      SizedBox(height: 4),
                      Text(
                        'Save your automatic connection preference',
                        style: TextStyle(
                          color: AppColors.textMuted,
                          fontSize: 12,
                        ),
                      ),
                    ],
                  ),
                ),
                Switch(
                  value: widget.vpnService.autoConnect,
                  activeColor: AppColors.neonGreen,
                  onChanged: (value) async {
                    try {
                      await widget.vpnService.setAutoConnect(value);

                      if (mounted) {
                        setState(() {});
                        _showMessage(
                          value
                              ? 'Auto Connect preference enabled.'
                              : 'Auto Connect preference disabled.',
                        );
                      }
                    } catch (error) {
                      _showMessage('Could not save setting: $error');
                    }
                  },
                ),
              ],
            ),
          ),

          _sectionTitle('PRIVACY & SECURITY'),

          InkWell(
            onTap: () => _showDialog(
              'PRIVACY INFORMATION',
              'FS VPN uses a device identifier for account activation. '
                  'Connection and account information may be processed '
                  'by the VPN service and its backend.\n\n'
                  'Avoid sharing your Device ID or account details publicly. '
                  'Ask the service owner for the complete privacy policy.',
            ),
            borderRadius: BorderRadius.circular(17),
            child: _tile(
              Icons.privacy_tip_outlined,
              'PRIVACY INFORMATION',
              'Learn about device identifiers and account information',
            ),
          ),

          InkWell(
            onTap: () => _showDialog(
              'SECURITY TIPS',
              'Keep FS VPN updated.\n\n'
                  'Only install updates from the official FS VPN '
                  'distribution source.\n\n'
                  'Never share your account password or private '
                  'activation information.',
            ),
            borderRadius: BorderRadius.circular(17),
            child: _tile(
              Icons.security_rounded,
              'SECURITY TIPS',
              'Protect your account and device',
            ),
          ),

          _sectionTitle('APPLICATION UPDATES'),

          Container(
            width: double.infinity,
            margin: const EdgeInsets.only(bottom: 12),
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(17),
              border: Border.all(
                color: AppColors.brandBlue.withOpacity(0.15),
              ),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Row(
                  children: [
                    Icon(
                      Icons.system_update_rounded,
                      color: AppColors.brandBlue,
                      size: 24,
                    ),
                    SizedBox(width: 10),
                    Text(
                      'FS VPN UPDATE CENTER',
                      style: TextStyle(
                        fontWeight: FontWeight.w900,
                        color: AppColors.textDark,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                Text(
                  'Installed version: $_appVersion',
                  style: const TextStyle(
                    color: AppColors.textMuted,
                    fontSize: 13,
                  ),
                ),
                const SizedBox(height: 14),
                SizedBox(
                  width: double.infinity,
                  child: ElevatedButton.icon(
                    onPressed:
                        _checkingUpdates ? null : _checkForUpdates,
                    icon: _checkingUpdates
                        ? const SizedBox(
                            width: 17,
                            height: 17,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: Colors.white,
                            ),
                          )
                        : const Icon(Icons.refresh_rounded),
                    label: Text(
                      _checkingUpdates
                          ? 'CHECKING...'
                          : 'CHECK FOR UPDATES',
                    ),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: AppColors.deepBlue,
                      foregroundColor: Colors.white,
                      padding: const EdgeInsets.symmetric(
                        vertical: 13,
                      ),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(12),
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),

          _sectionTitle('ABOUT'),

          InkWell(
            onTap: () => _showDialog(
              'ABOUT FS VPN',
              'FS VPN\n\n'
                  'FOUR SEVEN\n'
                  'Developer: FourSeven\n\n'
                  'Your VPN application for managing your '
                  'subscription and connection settings.\n\n'
                  'The actual VPN server connection depends on '
                  'valid server infrastructure and configuration.',
            ),
            borderRadius: BorderRadius.circular(17),
            child: _tile(
              Icons.info_outline_rounded,
              'ABOUT FS VPN',
              'FOUR SEVEN • Application information',
            ),
          ),

          const SizedBox(height: 18),

          Center(
            child: Column(
              children: [
                const Text(
                  'FS VPN',
                  style: TextStyle(
                    fontSize: 19,
                    fontWeight: FontWeight.w900,
                    color: AppColors.deepBlue,
                    letterSpacing: 3,
                  ),
                ),
                const SizedBox(height: 5),
                Text(
                  'FOUR SEVEN',
                  style: TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w700,
                    letterSpacing: 2,
                    color: AppColors.textMuted.withOpacity(0.8),
                  ),
                ),
                const SizedBox(height: 5),
                Text(
                  'Version $_appVersion',
                  style: const TextStyle(
                    fontSize: 11,
                    color: AppColors.textMuted,
                  ),
                ),
              ],
            ),
          ),

          const SizedBox(height: 25),
        ],
      ),
    );
  }

  Widget _tile(
    IconData icon,
    String title,
    String subtitle, {
    bool highlight = false,
  }) {
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(15),
      decoration: BoxDecoration(
        color: highlight
            ? const Color(0xFFE8ECFB)
            : Colors.white,
        borderRadius: BorderRadius.circular(17),
        border: highlight
            ? Border.all(
                color: AppColors.brandBlue.withOpacity(0.3),
              )
            : null,
      ),
      child: Row(
        children: [
          Container(
            width: 43,
            height: 43,
            decoration: BoxDecoration(
              color: AppColors.brandBlue.withOpacity(0.09),
              borderRadius: BorderRadius.circular(13),
            ),
            child: Icon(
              icon,
              color: AppColors.brandBlue,
              size: 22,
            ),
          ),
          const SizedBox(width: 13),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  style: const TextStyle(
                    fontWeight: FontWeight.w900,
                    color: AppColors.textDark,
                    fontSize: 14,
                  ),
                ),
                const SizedBox(height: 4),
                Text(
                  subtitle,
                  style: const TextStyle(
                    color: AppColors.textMuted,
                    fontSize: 12,
                    height: 1.4,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(width: 5),
          const Icon(
            Icons.chevron_right_rounded,
            color: AppColors.textMuted,
          ),
        ],
      ),
    );
  }
}
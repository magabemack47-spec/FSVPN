
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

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
  bool _loadingDevice = true;

  @override
  void initState() {
    super.initState();
    _loadDeviceId();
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

  Future<void> _copyDeviceId() async {
    if (_deviceId == 'Loading...' ||
        _deviceId == 'Unable to load Device ID') {
      return;
    }

    await Clipboard.setData(
      ClipboardData(text: _deviceId),
    );

    if (!mounted) return;

    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(
        content: Text('Device ID copied'),
        backgroundColor: AppColors.deepBlue,
      ),
    );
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
        content: Text(
          body,
          style: const TextStyle(
            color: AppColors.textMuted,
            height: 1.5,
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

  Future<void> _openAndroidSetting(
    String action,
    String title,
    String message,
  ) async {
    try {
      final uri = Uri.parse(action);

      final opened = await launchUrl(
        uri,
        mode: LaunchMode.externalApplication,
      );

      if (!opened && mounted) {
        _showDialog(title, message);
      }
    } catch (_) {
      if (mounted) {
        _showDialog(title, message);
      }
    }
  }

  void _openHotspotSettings() {
    _showDialog(
      'HOTSPOT & TETHERING',
      'Open your Android Hotspot settings to manage tethering. '
          'Sharing VPN traffic through a hotspot may require '
          'additional device or server support. FS VPN does not '
          'claim to enable Root or Proxy tethering automatically.',
    );
  }

  Widget _sectionTitle(String title) {
    return Padding(
      padding: const EdgeInsets.only(
        top: 15,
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
  }

  @override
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
            'Manage your FS VPN application',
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

          _sectionTitle('CONNECTION'),

          InkWell(
            onTap: () => _openAndroidSetting(
              'android.settings.VPN_SETTINGS',
              'VPN SETTINGS',
              'Open Android Settings and find the VPN section.',
            ),
            borderRadius: BorderRadius.circular(17),
            child: _tile(
              Icons.shield_outlined,
              'ANDROID VPN SETTINGS',
              'Manage Android VPN permissions and connections',
            ),
          ),

          InkWell(
            onTap: _openHotspotSettings,
            borderRadius: BorderRadius.circular(17),
            child: _tile(
              Icons.wifi_tethering_rounded,
              'HOTSPOT & TETHERING',
              'Information about sharing your connection',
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
                        'Connect automatically when supported by the app',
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
                    await widget.vpnService.setAutoConnect(value);

                    if (mounted) {
                      setState(() {});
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
                  'by the VPN service and its backend. Avoid sharing '
                  'your Device ID or account details publicly. '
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
              'SECURITY',
              'Keep your application updated. Only install FS VPN '
                  'updates from the official distribution source. '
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

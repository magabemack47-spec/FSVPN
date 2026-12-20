import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';
import '../theme/app_colors.dart';
import '../services/vpn_service.dart';
import '../services/device_service.dart';

class SettingsScreen extends StatefulWidget {
  final VpnService vpnService;
  const SettingsScreen({super.key, required this.vpnService});

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  String _deviceId = "Loading...";

  @override
  void initState() {
    super.initState();
    _loadDeviceId();
  }

  Future<void> _loadDeviceId() async {
    final id = await DeviceService.getDeviceId();
    if (mounted) setState(() => _deviceId = id);
  }

  void _copyDeviceId() {
    Clipboard.setData(ClipboardData(text: _deviceId));
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text("Device ID copied"), backgroundColor: AppColors.neonGreen),
    );
  }

  void _showDialog(String title, String body) {
    showDialog(
      context: context,
      builder: (_) => AlertDialog(
        backgroundColor: Colors.white,
        title: Text(title, style: const TextStyle(fontWeight: FontWeight.w900)),
        content: Text(body, style: const TextStyle(color: AppColors.textDark)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: const Text("CLOSE")),
        ],
      ),
    );
  }

  Future<void> _openAndroidSetting(String action, String fallbackTitle, String fallbackMsg) async {
    try {
      await launchUrl(Uri.parse(action));
    } catch (_) {
      _showDialog(fallbackTitle, fallbackMsg);
    }
  }

  @override
  Widget build(BuildContext context) {
    return SingleChildScrollView(
      padding: const EdgeInsets.all(18),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text("SETTINGS", style: TextStyle(fontSize: 26, fontWeight: FontWeight.w900, color: AppColors.textDark)),
          const SizedBox(height: 18),
          InkWell(
            onTap: _copyDeviceId,
            child: _tile(
              Icons.vpn_key_outlined,
              "DEVICE ID",
              "Tap to copy\n$_deviceId",
              highlight: true,
            ),
          ),
          InkWell(
            onTap: () => _openAndroidSetting(
              "android.settings.VPN_SETTINGS",
              "APP BYPASS",
              "Open Android VPN settings -> FS VPN -> enable bypass for apps you do not want using the VPN.",
            ),
            child: _tile(Icons.grid_view_outlined, "APP BYPASS", "Choose apps that connect without the VPN"),
          ),
          InkWell(
            onTap: () => _showDialog(
              "PRIVACY POLICY",
              "FS VPN does not record browsing history. All traffic is encrypted inside the active tunnel. Device ID is used only to activate your device.",
            ),
            child: _tile(Icons.lock_outline, "PRIVACY POLICY", "How VpnService and data are handled"),
          ),
          InkWell(
            onTap: () => _openAndroidSetting(
              "android.settings.VPN_SETTINGS",
              "ALWAYS-ON VPN",
              "Open Android Settings -> Network & Internet -> VPN -> FS VPN -> Enable Always-on VPN.",
            ),
            child: _tile(Icons.shield_outlined, "ALWAYS-ON VPN", "Open Android VPN settings to keep VPN on automatically"),
          ),
          InkWell(
            onTap: () => _openAndroidSetting(
              "android.settings.TETHER_SETTINGS",
              "HOTSPOT & TETHERING",
              "Enable Android Hotspot and turn on 'Allow clients to use VPN' on Android 10+.",
            ),
            child: _tile(Icons.device_hub_outlined, "HOTSPOT & TETHERING", "Share VPN via Hotspot Proxy"),
          ),
          InkWell(
            onTap: () => _showDialog(
              "ABOUT FS VPN",
              "FOUR SEVEN FS VPN\nVersion: 1.0.0\nDeveloper: FourSeven",
            ),
            child: _tile(Icons.info_outline, "ABOUT", "FS VPN - v1.0.0 - FourSeven"),
          ),
        ],
      ),
    );
  }

  Widget _tile(IconData icon, String title, String sub, {bool highlight = false}) {
    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: highlight ? const Color(0xFFE8ECFB) : Colors.white,
        borderRadius: BorderRadius.circular(16),
        border: highlight ? Border.all(color: AppColors.brandBlue.withOpacity(0.3)) : null,
      ),
      child: Row(
        children: [
          Icon(icon, color: AppColors.brandBlue),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: const TextStyle(fontWeight: FontWeight.w900, color: AppColors.textDark, fontSize: 15)),
                const SizedBox(height: 2),
                Text(sub, style: const TextStyle(color: AppColors.textMuted, fontSize: 12)),
              ],
            ),
          ),
          const Icon(Icons.chevron_right, color: AppColors.textMuted),
        ],
      ),
    );
  }
}

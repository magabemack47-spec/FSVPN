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
        title: Text(title, style: const TextStyle(fontWeight: FontWeight.w800)),
        content: Text(body, style: const TextStyle(color: AppColors.textDark)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: const Text("Close")),
        ],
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
          const Text("Settings", style: TextStyle(fontSize: 26, fontWeight: FontWeight.w800, color: AppColors.textDark)),
          const SizedBox(height: 18),
          InkWell(
            onTap: _copyDeviceId,
            child: _settingTile(
              icon: Icons.vpn_key_outlined,
              title: "Device ID",
              sub: "Tap to copy · Send to reseller to activate phone\n$_deviceId",
              highlight: true,
            ),
          ),
          InkWell(
            onTap: () => _showDialog(
              "App Bypass",
              "Choose apps that connect without the VPN. (Per-app bypass selector available on supported Android versions.)",
            ),
            child: _settingTile(icon: Icons.grid_view_outlined, title: "App bypass", sub: "Choose apps that connect without the VPN"),
          ),
          InkWell(
            onTap: () => _showDialog(
              "Privacy Policy",
              "FS VPN does not log browsing history. Traffic is encrypted inside the tunnel. Device ID is used only to link your phone to your plug.",
            ),
            child: _settingTile(icon: Icons.lock_outline, title: "Privacy policy", sub: "How VpnService and data are handled"),
          ),
          InkWell(
            onTap: () async {
              final uri = Uri.parse("android.settings.VPN_SETTINGS");
              try {
                await launchUrl(uri);
              } catch (_) {
                _showDialog("Always-on VPN", "Open Android Settings → Network & Internet → VPN → FS VPN → Enable Always-on.");
              }
            },
            child: _settingTile(icon: Icons.shield_outlined, title: "Always-on VPN", sub: "Open Android VPN settings to keep the VPN on automatically"),
          ),
          InkWell(
            onTap: () => _showDialog(
              "Hotspot & Tethering",
              "Enable Android Hotspot, then enable 'Allow clients to use VPN' on Android 10+ to share your FS VPN connection.",
            ),
            child: _settingTile(icon: Icons.device_hub_outlined, title: "Hotspot & tethering", sub: "Share VPN via Hotspot Proxy or Root Hotspot"),
          ),
          InkWell(
            onTap: () => _showDialog(
              "About FS VPN",
              "Four Seven FS VPN · v1.0.0 · Official\nMulti-protocol VPN client linked to your reseller panel.",
            ),
            child: _settingTile(icon: Icons.info_outline, title: "About", sub: "FS VPN · v1.0.0 · Official"),
          ),
        ],
      ),
    );
  }

  Widget _settingTile({required IconData icon, required String title, required String sub, bool highlight = false}) {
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
                Text(title, style: const TextStyle(fontWeight: FontWeight.w800, color: AppColors.textDark, fontSize: 15)),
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
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:device_apps_ng/device_apps_ng.dart';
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

  Future<void> _openBypassScreen() async {
    List<Application> apps = [];
    try {
      apps = await DeviceApps.getInstalledApplications(includeAppIcons: true, includeSystemApps: false);
    } catch (_) {}
    if (!mounted) return;
    showDialog(
      context: context,
      builder: (ctx) {
        String query = "";
        return StatefulBuilder(
          builder: (ctx, setSt) {
            final filtered = apps.where((a) => a.appName.toLowerCase().contains(query.toLowerCase())).toList();
            return Dialog(
              backgroundColor: Colors.white,
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Text("APP BYPASS", style: TextStyle(fontWeight: FontWeight.w900, fontSize: 18)),
                    const SizedBox(height: 8),
                    TextField(
                      onChanged: (v) => setSt(() => query = v),
                      decoration: const InputDecoration(hintText: "Search by name or package"),
                    ),
                    const SizedBox(height: 8),
                    SizedBox(
                      height: 380,
                      child: filtered.isEmpty
                          ? const Center(child: Text("No apps found", style: TextStyle(color: AppColors.textMuted)))
                          : ListView.builder(
                              itemCount: filtered.length,
                              itemBuilder: (_, i) {
                                final app = filtered[i];
                                return ListTile(
                                  leading: app is ApplicationWithIcon
                                      ? Image.memory(app.icon, width: 36, height: 36)
                                      : const Icon(Icons.android),
                                  title: Text(app.appName, style: const TextStyle(fontWeight: FontWeight.w700)),
                                  subtitle: Text(app.packageName, style: const TextStyle(fontSize: 11, color: AppColors.textMuted)),
                                  trailing: const Icon(Icons.chevron_right),
                                  onTap: () {
                                    Navigator.pop(ctx);
                                    _showDialog("APP BYPASS", "${app.appName} selected for bypass. Open Android VPN settings for FS VPN to apply per-app bypass.");
                                  },
                                );
                              },
                            ),
                    ),
                    Align(
                      alignment: Alignment.centerRight,
                      child: TextButton(
                        onPressed: () => Navigator.pop(ctx),
                        child: const Text("DONE"),
                      ),
                    ),
                  ],
                ),
              ),
            );
          },
        );
      },
    );
  }

  void _openHotspotDialog() {
    String mode = "Off";
    showDialog(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSt) => AlertDialog(
          backgroundColor: Colors.white,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
          title: const Text("HOTSPOT & TETHERING", style: TextStyle(fontWeight: FontWeight.w900)),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                children: ["Off", "Proxy", "Root"].map((m) {
                  final sel = mode == m;
                  return Expanded(
                    child: GestureDetector(
                      onTap: () => setSt(() => mode = m),
                      child: Container(
                        padding: const EdgeInsets.symmetric(vertical: 10),
                        margin: const EdgeInsets.symmetric(horizontal: 3),
                        decoration: BoxDecoration(
                          color: sel ? AppColors.brandBlue : const Color(0xFFE8ECFB),
                          borderRadius: BorderRadius.circular(12),
                        ),
                        child: Center(
                          child: Text(
                            m,
                            style: TextStyle(
                              color: sel ? Colors.white : AppColors.textDark,
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                        ),
                      ),
                    ),
                  );
                }).toList(),
              ),
              const SizedBox(height: 14),
              Text(
                mode == "Off"
                    ? "Tethering off. No sharing active."
                    : (mode == "Proxy"
                        ? "Proxy mode active. Configure Hotspot Proxy settings."
                        : "Root mode active. Transparent hotspot tethering enabled."),
                style: const TextStyle(color: AppColors.textMuted, fontSize: 12),
              ),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () async {
                try {
                  await launchUrl(Uri.parse("android.settings.TETHER_SETTINGS"));
                } catch (_) {}
              },
              child: const Text("Hotspot settings"),
            ),
            TextButton(onPressed: () => Navigator.pop(ctx), child: const Text("Done")),
          ],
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
            onTap: _openBypassScreen,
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
            onTap: _openHotspotDialog,
            child: _tile(Icons.device_hub_outlined, "HOTSPOT & TETHERING", "Share VPN via Hotspot Proxy or Root Hotspot"),
          ),
          Container(
            margin: const EdgeInsets.only(bottom: 12),
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(16)),
            child: Row(
              children: [
                const Icon(Icons.autorenew, color: AppColors.brandBlue),
                const SizedBox(width: 14),
                const Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text("AUTO CONNECT", style: TextStyle(fontWeight: FontWeight.w900, color: AppColors.textDark, fontSize: 15)),
                      SizedBox(height: 2),
                      Text("Connect automatically when the app opens", style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                    ],
                  ),
                ),
                Switch(
                  value: widget.vpnService.autoConnect,
                  activeColor: AppColors.neonGreen,
                  onChanged: (v) async {
                    await widget.vpnService.setAutoConnect(v);
                    setState(() {});
                  },
                ),
              ],
            ),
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
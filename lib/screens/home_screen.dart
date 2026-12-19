import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import '../theme/app_colors.dart';
import '../services/vpn_service.dart';

class HomeScreen extends StatefulWidget {
  final VpnService vpnService;
  const HomeScreen({super.key, required this.vpnService});

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  bool _busy = false;
  bool _connected = false;

  Future<void> _launchUrl(String url) async {
    final uri = Uri.parse(url);
    if (!await launchUrl(uri, mode: LaunchMode.externalApplication)) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text("Cannot open $url"), backgroundColor: AppColors.danger),
        );
      }
    }
  }

  Future<void> _toggle() async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      if (_connected) {
        await widget.vpnService.disconnect();
        setState(() => _connected = false);
      } else {
        const demoLink = "vless://11111111-2222-3333-4444-555555555555@demo.fourseven.co.za:443?security=tls&type=ws&path=%2Ffs#Cellc-ZA";
        await widget.vpnService.connectDemoOrLink(demoLink);
        setState(() => _connected = true);
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text("Connection error: $e"), backgroundColor: AppColors.danger),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return SingleChildScrollView(
      padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 10),
      child: Column(
        children: [
          Row(
            children: [
              const Text("FS VPN", style: TextStyle(fontSize: 26, fontWeight: FontWeight.w800, color: AppColors.brandBlue)),
              const SizedBox(width: 6),
              const Icon(Icons.eco, color: AppColors.brandBlue, size: 22),
              const Spacer(),
              const Text("M5CPX", style: TextStyle(fontWeight: FontWeight.w700, color: AppColors.brandBlue)),
              const SizedBox(width: 12),
              IconButton(
                icon: const Icon(Icons.refresh, color: AppColors.textDark),
                onPressed: () => widget.vpnService.sendHeartbeat("M5CPX"),
              ),
            ],
          ),
          const SizedBox(height: 12),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(color: const Color(0xFFEBEEF7), borderRadius: BorderRadius.circular(16)),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text("Contact your seller", style: TextStyle(fontWeight: FontWeight.w700, color: AppColors.textMuted, fontSize: 13)),
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton(
                        style: OutlinedButton.styleFrom(
                          side: const BorderSide(color: AppColors.brandBlue),
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
                          padding: const EdgeInsets.symmetric(vertical: 12),
                        ),
                        onPressed: () => _launchUrl("https://wa.me/27000000000"),
                        child: const Text("WhatsApp", style: TextStyle(color: AppColors.brandBlue, fontWeight: FontWeight.w700)),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: OutlinedButton(
                        style: OutlinedButton.styleFrom(
                          side: const BorderSide(color: AppColors.brandBlue),
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
                          padding: const EdgeInsets.symmetric(vertical: 12),
                        ),
                        onPressed: () => _launchUrl("https://t.me/foursevenvpn"),
                        child: const Text("Telegram", style: TextStyle(color: AppColors.brandBlue, fontWeight: FontWeight.w700)),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          const SizedBox(height: 24),
          GestureDetector(
            onTap: _toggle,
            child: Container(
              width: 220,
              height: 220,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: Colors.white,
                boxShadow: [
                  BoxShadow(
                    color: (_connected ? AppColors.neonGreen : AppColors.brandBlue).withOpacity(0.25),
                    blurRadius: 30,
                    spreadRadius: 4,
                  ),
                ],
              ),
              child: Container(
                margin: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  gradient: _connected ? AppColors.ringGradient : null,
                  border: Border.all(color: _connected ? Colors.transparent : AppColors.brandBlue.withOpacity(0.45), width: 10),
                ),
                child: Center(
                  child: _busy
                      ? const CircularProgressIndicator(color: AppColors.neonGreen)
                      : Icon(Icons.power_settings_new, size: 72, color: _connected ? AppColors.neonGreen : AppColors.softGreen),
                ),
              ),
            ),
          ),
          const SizedBox(height: 18),
          Text(
            _connected ? "Connected" : "Disconnected",
            style: TextStyle(fontSize: 26, fontWeight: FontWeight.w800, color: _connected ? AppColors.neonGreen : AppColors.textMuted),
          ),
          const SizedBox(height: 6),
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              const Icon(Icons.graphic_eq, color: AppColors.neonGreen, size: 18),
              const SizedBox(width: 4),
              Text("${widget.vpnService.pingMs} ms", style: const TextStyle(color: AppColors.neonGreen, fontWeight: FontWeight.w700)),
            ],
          ),
          const SizedBox(height: 22),
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(20)),
            child: Row(
              children: [
                Container(
                  width: 46,
                  height: 46,
                  decoration: BoxDecoration(color: const Color(0xFFE8ECFB), borderRadius: BorderRadius.circular(12)),
                  child: const Icon(Icons.public, color: AppColors.brandBlue),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(widget.vpnService.currentServerName, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16, color: AppColors.textDark)),
                      const Text("Standard Tunnel", style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                      const SizedBox(height: 4),
                      const Row(
                        children: [
                          Icon(Icons.build, size: 13, color: Colors.brown),
                          SizedBox(width: 4),
                          Text("Server maintenance soon", style: TextStyle(color: Colors.brown, fontSize: 12, fontWeight: FontWeight.w600)),
                        ],
                      ),
                      const SizedBox(height: 4),
                      Row(
                        children: [
                          const Icon(Icons.battery_charging_full, size: 14, color: AppColors.softGreen),
                          const SizedBox(width: 6),
                          const Icon(Icons.signal_cellular_alt, size: 14, color: AppColors.softGreen),
                          const SizedBox(width: 8),
                          const Icon(Icons.people_outline, size: 14, color: AppColors.softGreen),
                          const SizedBox(width: 4),
                          Text("${widget.vpnService.onlineCount} online", style: const TextStyle(color: AppColors.softGreen, fontSize: 12, fontWeight: FontWeight.w600)),
                        ],
                      ),
                    ],
                  ),
                ),
                const Icon(Icons.keyboard_arrow_down, color: AppColors.textMuted),
              ],
            ),
          ),
          const SizedBox(height: 14),
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              _chip(Icons.arrow_downward, "${widget.vpnService.downloadMB.toInt()} MB", AppColors.brandBlue),
              const SizedBox(width: 12),
              _chip(Icons.arrow_upward, "${widget.vpnService.uploadMB.toInt()} MB", AppColors.softGreen),
            ],
          ),
        ],
      ),
    );
  }

  Widget _chip(IconData icon, String text, Color color) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
      decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(24)),
      child: Row(
        children: [
          Icon(icon, size: 16, color: color),
          const SizedBox(width: 6),
          Text(text, style: TextStyle(fontWeight: FontWeight.w700, color: color)),
        ],
      ),
    );
  }
}
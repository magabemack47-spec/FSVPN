import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';
import '../theme/app_colors.dart';
import '../services/vpn_service.dart';
import '../services/device_service.dart';

class HomeScreen extends StatefulWidget {
  final VpnService vpnService;
  const HomeScreen({super.key, required this.vpnService});

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  String _deviceId = "Loading...";

  @override
  void initState() {
    super.initState();
    _init();
  }

  Future<void> _init() async {
    _deviceId = await DeviceService.getDeviceId();
    await widget.vpnService.loadSavedLink();
    await widget.vpnService.refreshFromPanel();
    if (mounted) setState(() {});
  }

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
    if (widget.vpnService.isConnecting) return;
    if (!widget.vpnService.isLinked) {
      _showActivateDialog();
      return;
    }
    setState(() {});
    try {
      if (widget.vpnService.isConnected) {
        await widget.vpnService.disconnect();
      } else {
        await widget.vpnService.connect();
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text("$e"), backgroundColor: AppColors.danger),
        );
      }
    } finally {
      if (mounted) setState(() {});
    }
  }

  void _showActivateDialog() {
    final codeController = TextEditingController();
    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: Colors.white,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
        title: const Text("ACTIVATE FS VPN", style: TextStyle(fontWeight: FontWeight.w900)),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                "1. Copy your Device ID below.\n2. Send it to your seller.\n3. Enter your Plug code to activate.",
                style: TextStyle(fontSize: 12, color: AppColors.textMuted),
              ),
              const SizedBox(height: 10),
              Container(
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(color: const Color(0xFFEBEEF7), borderRadius: BorderRadius.circular(10)),
                child: Row(
                  children: [
                    Expanded(
                      child: SelectableText(
                        _deviceId,
                        style: const TextStyle(fontSize: 11, fontFamily: 'monospace', fontWeight: FontWeight.w800),
                      ),
                    ),
                    IconButton(
                      icon: const Icon(Icons.copy, size: 18, color: AppColors.brandBlue),
                      onPressed: () {
                        Clipboard.setData(ClipboardData(text: _deviceId));
                        ScaffoldMessenger.of(context).showSnackBar(
                          const SnackBar(content: Text("Device ID copied"), backgroundColor: AppColors.neonGreen),
                        );
                      },
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: codeController,
                decoration: const InputDecoration(labelText: "Plug Code"),
              ),
            ],
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text("CANCEL")),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: AppColors.brandBlue, foregroundColor: Colors.white),
            onPressed: () async {
              if (codeController.text.trim().isEmpty) return;
              final ok = await widget.vpnService.requestActivationByResellerCode(codeController.text.trim());
              if (ctx.mounted) Navigator.pop(ctx);
              if (mounted) {
                ScaffoldMessenger.of(context).showSnackBar(
                  SnackBar(
                    content: Text(ok ? "Request sent. Wait for activation then refresh." : "Server unreachable. Try again."),
                    backgroundColor: ok ? AppColors.neonGreen : AppColors.danger,
                  ),
                );
              }
            },
            child: const Text("SEND"),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final vpn = widget.vpnService;
    return SingleChildScrollView(
      padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
      child: Column(
        children: [
          Row(
            children: [
              const Text("FS VPN", style: TextStyle(fontSize: 30, fontWeight: FontWeight.w900, color: AppColors.brandBlue, letterSpacing: 0.5)),
              const Spacer(),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                decoration: BoxDecoration(color: const Color(0xFFE8ECFB), borderRadius: BorderRadius.circular(12)),
                child: Text(
                  vpn.isLinked ? "ACTIVE" : "NOT LINKED",
                  style: const TextStyle(fontWeight: FontWeight.w800, color: AppColors.brandBlue, fontSize: 11),
                ),
              ),
              IconButton(
                icon: const Icon(Icons.refresh, color: AppColors.textDark),
                onPressed: () async {
                  await _init();
                  if (mounted) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      const SnackBar(content: Text("Status refreshed"), backgroundColor: AppColors.brandBlue),
                    );
                  }
                },
              ),
            ],
          ),
          const SizedBox(height: 10),
          if (vpn.announcements.isNotEmpty)
            Container(
              width: double.infinity,
              margin: const EdgeInsets.only(bottom: 14),
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: const Color(0xFFE8ECFB),
                borderRadius: BorderRadius.circular(16),
                border: Border.all(color: AppColors.brandBlue.withOpacity(0.3)),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      const Icon(Icons.campaign, color: AppColors.brandBlue, size: 18),
                      const SizedBox(width: 6),
                      Text(vpn.announcements.first.title, style: const TextStyle(fontWeight: FontWeight.w900, color: AppColors.brandBlue)),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Text(vpn.announcements.first.body, style: const TextStyle(color: AppColors.textDark, fontSize: 12)),
                ],
              ),
            ),
          if (vpn.isLinked)
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(16)),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text("EMERGENCY SUPPORT", style: TextStyle(fontWeight: FontWeight.w900, color: AppColors.textMuted, fontSize: 12)),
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
                          onPressed: () => _launchUrl(VpnService.adminWhatsApp),
                          child: const Text("WHATSAPP", style: TextStyle(color: AppColors.brandBlue, fontWeight: FontWeight.w800)),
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
                          onPressed: () => _launchUrl(VpnService.adminTelegram),
                          child: const Text("TELEGRAM", style: TextStyle(color: AppColors.brandBlue, fontWeight: FontWeight.w800)),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          const SizedBox(height: 22),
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
                    color: (vpn.isConnected ? AppColors.neonGreen : AppColors.brandBlue).withOpacity(0.28),
                    blurRadius: 32,
                    spreadRadius: 4,
                  ),
                ],
              ),
              child: Container(
                margin: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  gradient: vpn.isConnected ? AppColors.ringGradient : null,
                  border: Border.all(
                    color: vpn.isConnected ? Colors.transparent : AppColors.brandBlue.withOpacity(0.45),
                    width: 10,
                  ),
                ),
                child: Center(
                  child: vpn.isConnecting
                      ? const CircularProgressIndicator(color: AppColors.neonGreen)
                      : Icon(
                          Icons.power_settings_new,
                          size: 74,
                          color: vpn.isConnected ? Colors.white : AppColors.softGreen,
                        ),
                ),
              ),
            ),
          ),
          const SizedBox(height: 18),
          Text(
            vpn.isConnected ? "CONNECTED" : "DISCONNECTED",
            style: TextStyle(
              fontSize: 26,
              fontWeight: FontWeight.w900,
              color: vpn.isConnected ? AppColors.neonGreen : AppColors.textMuted,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            vpn.isConnected ? "${vpn.pingMs} ms" : (vpn.isLinked ? "Tap power to connect" : "Activate device to start"),
            style: TextStyle(
              color: vpn.isConnected ? AppColors.neonGreen : AppColors.textMuted,
              fontWeight: FontWeight.w700,
            ),
          ),
          const SizedBox(height: 22),
          if (vpn.isLinked)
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
                        Text(vpn.serverName, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16, color: AppColors.textDark)),
                        Text(vpn.planName, style: const TextStyle(color: AppColors.textMuted, fontSize: 12)),
                        Text("Valid: ${vpn.validUntil} (${vpn.daysLeft})", style: const TextStyle(color: AppColors.softGreen, fontSize: 12, fontWeight: FontWeight.w700)),
                      ],
                    ),
                  ),
                ],
              ),
            )
          else
            GestureDetector(
              onTap: _showActivateDialog,
              child: Container(
                width: double.infinity,
                padding: const EdgeInsets.all(18),
                decoration: BoxDecoration(
                  color: Colors.white,
                  borderRadius: BorderRadius.circular(20),
                  border: Border.all(color: AppColors.brandBlue.withOpacity(0.4), width: 1.5),
                ),
                child: Column(
                  children: [
                    const Icon(Icons.link, color: AppColors.brandBlue, size: 32),
                    const SizedBox(height: 8),
                    const Text("NO ACTIVE PLUG", style: TextStyle(fontWeight: FontWeight.w900, fontSize: 16, color: AppColors.textDark)),
                    const SizedBox(height: 4),
                    SelectableText(
                      "DEVICE ID: $_deviceId",
                      style: const TextStyle(fontSize: 11, fontFamily: 'monospace', fontWeight: FontWeight.w700, color: AppColors.brandBlue),
                    ),
                    const SizedBox(height: 12),
                    ElevatedButton(
                      style: ElevatedButton.styleFrom(
                        backgroundColor: AppColors.brandBlue,
                        foregroundColor: Colors.white,
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
                      ),
                      onPressed: _showActivateDialog,
                      child: const Text("ACTIVATE DEVICE"),
                    ),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }
}
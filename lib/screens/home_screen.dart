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
  bool _busy = false;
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
    if (_busy) return;
    if (!widget.vpnService.isLinked) {
      _showActivateDialog();
      return;
    }
    setState(() => _busy = true);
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
      if (mounted) setState(() => _busy = false);
    }
  }

  void _showActivateDialog() {
    final codeController = TextEditingController();

    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: Colors.white,
        title: const Text("Activate / Buy Plug", style: TextStyle(fontWeight: FontWeight.w800)),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                "1. Copy your Device ID and send it to your reseller.\n2. Enter the Reseller Code or Plug code you bought.",
                style: TextStyle(fontSize: 12, color: AppColors.textMuted),
              ),
              const SizedBox(height: 10),
              Container(
                padding: const EdgeInsets.all(8),
                decoration: BoxDecoration(color: const Color(0xFFEBEEF7), borderRadius: BorderRadius.circular(8)),
                child: Row(
                  children: [
                    Expanded(
                      child: SelectableText(
                        "Device ID:\n$_deviceId",
                        style: const TextStyle(fontSize: 11, fontFamily: 'monospace', fontWeight: FontWeight.w700),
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
                decoration: const InputDecoration(labelText: "Reseller Code / Plug Code"),
              ),
            ],
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text("Cancel")),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: AppColors.brandBlue, foregroundColor: Colors.white),
            onPressed: () async {
              if (codeController.text.trim().isEmpty) return;
              final ok = await widget.vpnService.requestActivationByResellerCode(codeController.text.trim());
              if (ctx.mounted) Navigator.pop(ctx);
              if (mounted) {
                ScaffoldMessenger.of(context).showSnackBar(
                  SnackBar(
                    content: Text(ok ? "Request sent! Wait for activation, then tap refresh." : "Cannot reach panel. Try again."),
                    backgroundColor: ok ? AppColors.neonGreen : AppColors.danger,
                  ),
                );
              }
            },
            child: const Text("Send Request"),
          ),
        ],
      ),
    );
  }

  void _showServerDetails() {
    showModalBottomSheet(
      context: context,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(20))),
      builder: (_) => Padding(
        padding: const EdgeInsets.all(20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(widget.vpnService.serverName, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
            const SizedBox(height: 6),
            Text("Plug: ${widget.vpnService.planName}", style: const TextStyle(color: AppColors.textMuted)),
            Text("Valid: ${widget.vpnService.validUntil} (${widget.vpnService.daysLeft})", style: const TextStyle(color: AppColors.textMuted)),
            const SizedBox(height: 16),
            SizedBox(
              width: double.infinity,
              child: OutlinedButton(
                style: OutlinedButton.styleFrom(foregroundColor: AppColors.danger, side: const BorderSide(color: AppColors.danger)),
                onPressed: () async {
                  await widget.vpnService.unlinkDevice();
                  if (context.mounted) Navigator.pop(context);
                  setState(() {});
                },
                child: const Text("Unlink Device"),
              ),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final vpn = widget.vpnService;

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
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                decoration: BoxDecoration(color: const Color(0xFFE8ECFB), borderRadius: BorderRadius.circular(12)),
                child: Text(
                  vpn.isLinked ? "Active Plug" : "Not Linked",
                  style: const TextStyle(fontWeight: FontWeight.w700, color: AppColors.brandBlue, fontSize: 12),
                ),
              ),
              const SizedBox(width: 8),
              IconButton(
                icon: const Icon(Icons.refresh, color: AppColors.textDark),
                onPressed: () async {
                  await _init();
                  if (mounted) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      const SnackBar(content: Text("Status refreshed from panel"), backgroundColor: AppColors.brandBlue),
                    );
                  }
                },
              ),
            ],
          ),
          const SizedBox(height: 12),

          // Emergency Contact - ONLY shown after plug is linked
          if (vpn.isLinked)
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(color: const Color(0xFFEBEEF7), borderRadius: BorderRadius.circular(16)),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text("Emergency Support (Admin)", style: TextStyle(fontWeight: FontWeight.w700, color: AppColors.textMuted, fontSize: 13)),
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
                          onPressed: () => _launchUrl(VpnService.adminTelegram),
                          child: const Text("Telegram", style: TextStyle(color: AppColors.brandBlue, fontWeight: FontWeight.w700)),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          const SizedBox(height: 24),

          // Big Power Button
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
                    color: (vpn.isConnected ? AppColors.neonGreen : AppColors.brandBlue).withOpacity(0.25),
                    blurRadius: 30,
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
                  child: _busy
                      ? const CircularProgressIndicator(color: AppColors.neonGreen)
                      : Icon(
                          Icons.power_settings_new,
                          size: 72,
                          color: vpn.isConnected ? Colors.white : AppColors.softGreen,
                        ),
                ),
              ),
            ),
          ),
          const SizedBox(height: 18),

          Text(
            vpn.isConnected ? "Connected" : "Disconnected",
            style: TextStyle(
              fontSize: 26,
              fontWeight: FontWeight.w800,
              color: vpn.isConnected ? AppColors.neonGreen : AppColors.textMuted,
            ),
          ),
          const SizedBox(height: 6),
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(Icons.graphic_eq, color: vpn.isConnected ? AppColors.neonGreen : AppColors.textMuted, size: 18),
              const SizedBox(width: 4),
              Text(
                vpn.isConnected ? "${vpn.pingMs} ms" : "Tap power to connect",
                style: TextStyle(
                  color: vpn.isConnected ? AppColors.neonGreen : AppColors.textMuted,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ],
          ),
          const SizedBox(height: 22),

          // Server Card only when linked - No Cellc-ZA fake data!
          if (vpn.isLinked)
            GestureDetector(
              onTap: _showServerDetails,
              child: Container(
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
                          const SizedBox(height: 4),
                          Text("Valid: ${vpn.validUntil} · ${vpn.daysLeft}", style: const TextStyle(color: AppColors.softGreen, fontSize: 12, fontWeight: FontWeight.w600)),
                        ],
                      ),
                    ),
                    const Icon(Icons.keyboard_arrow_down, color: AppColors.textMuted),
                  ],
                ),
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
                    const Text("No Active Plug", style: TextStyle(fontWeight: FontWeight.w800, fontSize: 16, color: AppColors.textDark)),
                    const SizedBox(height: 4),
                    SelectableText(
                      "Device ID: $_deviceId",
                      style: const TextStyle(fontSize: 12, fontFamily: 'monospace', fontWeight: FontWeight.w700, color: AppColors.brandBlue),
                    ),
                    const SizedBox(height: 6),
                    const Text(
                      "Send your Device ID to your reseller, then enter your Reseller/Plug code to activate.",
                      textAlign: TextAlign.center,
                      style: TextStyle(color: AppColors.textMuted, fontSize: 12),
                    ),
                    const SizedBox(height: 12),
                    ElevatedButton(
                      style: ElevatedButton.styleFrom(
                        backgroundColor: AppColors.brandBlue,
                        foregroundColor: Colors.white,
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
                      ),
                      onPressed: _showActivateDialog,
                      child: const Text("Activate / Buy Plug"),
                    ),
                  ],
                ),
              ),
            ),
          const SizedBox(height: 14),
        ],
      ),
    );
  }
}
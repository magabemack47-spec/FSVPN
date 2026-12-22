import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

import '../theme/app_colors.dart';
import '../services/vpn_service.dart';
import '../services/device_service.dart';

class HomeScreen extends StatefulWidget {
  final VpnService vpnService;

  const HomeScreen({
    super.key,
    required this.vpnService,
  });

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  String _deviceId = "Loading...";

  @override
  void initState() {
    super.initState();

    _init();

    widget.vpnService.startRealTime(onChanged: () {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    widget.vpnService.stopRealTime();
    super.dispose();
  }

  Future<void> _init() async {
    _deviceId = await DeviceService.getDeviceId();

    await widget.vpnService.loadSavedLink();
    await widget.vpnService.refreshFromPanel();

    if (widget.vpnService.autoConnect &&
        widget.vpnService.isLinked &&
        !widget.vpnService.isConnected) {
      try {
        await widget.vpnService.connect();
      } catch (_) {}
    }

    if (mounted) setState(() {});
  }

  Future<void> _launchUrl(String url) async {
    final uri = Uri.parse(url);

    if (!await launchUrl(
      uri,
      mode: LaunchMode.externalApplication,
    )) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text("Cannot open $url"),
            backgroundColor: AppColors.danger,
          ),
        );
      }
    }
  }

  Future<void> _toggle() async {
    if (widget.vpnService.isConnecting) return;

    if (!widget.vpnService.isLinked) {
      if (widget.vpnService.isBlocked ||
          widget.vpnService.isExpired) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(widget.vpnService.statusMessage),
            backgroundColor: AppColors.danger,
          ),
        );
        return;
      }

      _showDeviceIdDialog();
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
          SnackBar(
            content: Text("$e"),
            backgroundColor: AppColors.danger,
          ),
        );
      }
    } finally {
      if (mounted) setState(() {});
    }
  }

  Color _pingColor(int ping) {
    if (ping <= 0) return AppColors.textMuted;
    if (ping < 100) return AppColors.neonGreen;
    if (ping < 200) return Colors.orange;
    return AppColors.danger;
  }

  String _pingQuality(int ping) {
    if (!widget.vpnService.isConnected || ping <= 0) {
      return "WAITING FOR TEST";
    }
    if (ping < 100) return "EXCELLENT";
    if (ping < 200) return "MODERATE";
    return "HIGH LATENCY";
  }

  Widget _buildPingCard() {
    final vpn = widget.vpnService;
    final ping = vpn.pingMs;
    final color = _pingColor(ping);

    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(
          color: color.withOpacity(0.35),
        ),
      ),
      child: Row(
        children: [
          Container(
            width: 46,
            height: 46,
            decoration: BoxDecoration(
              color: color.withOpacity(0.12),
              borderRadius: BorderRadius.circular(13),
            ),
            child: Icon(
              Icons.speed,
              color: color,
              size: 25,
            ),
          ),
          const SizedBox(width: 13),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  "VPN PING",
                  style: TextStyle(
                    fontWeight: FontWeight.w900,
                    fontSize: 11,
                    color: AppColors.textMuted,
                    letterSpacing: 1,
                  ),
                ),
                const SizedBox(height: 4),
                Text(
                  _pingQuality(ping),
                  style: TextStyle(
                    color: color,
                    fontWeight: FontWeight.w800,
                    fontSize: 11,
                  ),
                ),
              ],
            ),
          ),
          Text(
            vpn.isConnected && ping > 0 ? "$ping ms" : "-- ms",
            style: TextStyle(
              color: color,
              fontWeight: FontWeight.w900,
              fontSize: 22,
            ),
          ),
        ],
      ),
    );
  }

  void _showDeviceIdDialog() {
    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: Colors.white,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(18),
        ),
        title: const Text(
          "ACTIVATE FS VPN",
          style: TextStyle(fontWeight: FontWeight.w900),
        ),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              "Send your Device ID to your seller on WhatsApp or Telegram. Once they activate your account, tap Refresh on Home.",
              style: TextStyle(
                fontSize: 12,
                color: AppColors.textMuted,
              ),
            ),
            const SizedBox(height: 10),
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: const Color(0xFFEBEEF7),
                borderRadius: BorderRadius.circular(10),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: SelectableText(
                      _deviceId,
                      style: const TextStyle(
                        fontSize: 11,
                        fontFamily: 'monospace',
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                  ),
                  IconButton(
                    icon: const Icon(
                      Icons.copy,
                      size: 18,
                      color: AppColors.brandBlue,
                    ),
                    onPressed: () {
                      Clipboard.setData(
                        ClipboardData(text: _deviceId),
                      );

                      ScaffoldMessenger.of(context).showSnackBar(
                        const SnackBar(
                          content: Text("Device ID copied"),
                          backgroundColor: AppColors.neonGreen,
                        ),
                      );
                    },
                  ),
                ],
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text("CLOSE"),
          ),
        ],
      ),
    );
  }  @override
  Widget build(BuildContext context) {
    final vpn = widget.vpnService;

    final bool showBlocked = vpn.isBlocked;
    final bool showExpired = vpn.isExpired;

    final Color statusColor = showBlocked
        ? AppColors.danger
        : showExpired
            ? Colors.deepOrange
            : AppColors.brandBlue;

    return SingleChildScrollView(
      padding: const EdgeInsets.symmetric(
        horizontal: 18,
        vertical: 12,
      ),
      child: Column(
        children: [
          Row(
            children: [
              const Text(
                "FS VPN",
                style: TextStyle(
                  fontSize: 30,
                  fontWeight: FontWeight.w900,
                  color: AppColors.brandBlue,
                  letterSpacing: 0.5,
                ),
              ),
              const Spacer(),
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 10,
                  vertical: 5,
                ),
                decoration: BoxDecoration(
                  color: showBlocked
                      ? AppColors.danger.withOpacity(0.15)
                      : showExpired
                          ? Colors.orange.withOpacity(0.15)
                          : const Color(0xFFE8ECFB),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Text(
                  showBlocked
                      ? "BLOCKED"
                      : showExpired
                          ? "RENEW UR PLUG"
                          : (vpn.isLinked ? "ACTIVE" : "NOT LINKED"),
                  style: TextStyle(
                    fontWeight: FontWeight.w800,
                    color: statusColor,
                    fontSize: 11,
                  ),
                ),
              ),
              IconButton(
                icon: const Icon(
                  Icons.refresh,
                  color: AppColors.textDark,
                ),
                onPressed: () async {
                  await _init();

                  if (mounted) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      const SnackBar(
                        content: Text("Status refreshed"),
                        backgroundColor: AppColors.brandBlue,
                      ),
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
                border: Border.all(
                  color: AppColors.brandBlue.withOpacity(0.3),
                ),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    "From The Owner",
                    style: TextStyle(
                      fontWeight: FontWeight.w900,
                      color: AppColors.brandBlue,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    vpn.announcements.first.body,
                    style: const TextStyle(
                      color: AppColors.textDark,
                      fontSize: 12,
                    ),
                  ),
                ],
              ),
            ),

          if (vpn.isLinked)
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(16),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    "EMERGENCY SUPPORT",
                    style: TextStyle(
                      fontWeight: FontWeight.w900,
                      color: AppColors.textMuted,
                      fontSize: 12,
                    ),
                  ),
                  const SizedBox(height: 10),
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton(
                          style: OutlinedButton.styleFrom(
                            side: const BorderSide(
                              color: AppColors.brandBlue,
                            ),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(24),
                            ),
                            padding: const EdgeInsets.symmetric(
                              vertical: 12,
                            ),
                          ),
                          onPressed: () =>
                              _launchUrl(VpnService.adminWhatsApp),
                          child: const Text(
                            "WHATSAPP",
                            style: TextStyle(
                              color: AppColors.brandBlue,
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: OutlinedButton(
                          style: OutlinedButton.styleFrom(
                            side: const BorderSide(
                              color: AppColors.brandBlue,
                            ),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(24),
                            ),
                            padding: const EdgeInsets.symmetric(
                              vertical: 12,
                            ),
                          ),
                          onPressed: () =>
                              _launchUrl(VpnService.adminTelegram),
                          child: const Text(
                            "TELEGRAM",
                            style: TextStyle(
                              color: AppColors.brandBlue,
                              fontWeight: FontWeight.w800,
                            ),
                          ),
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
                    color: (showBlocked
                            ? AppColors.danger
                            : showExpired
                                ? Colors.orange
                                : (vpn.isConnected
                                    ? AppColors.neonGreen
                                    : AppColors.brandBlue))
                        .withOpacity(0.28),
                    blurRadius: 32,
                    spreadRadius: 4,
                  ),
                ],
              ),
              child: Container(
                margin: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  gradient:
                      vpn.isConnected ? AppColors.ringGradient : null,
                  border: Border.all(
                    color: showBlocked
                        ? AppColors.danger
                        : showExpired
                            ? Colors.orange
                            : (vpn.isConnected
                                ? Colors.transparent
                                : AppColors.brandBlue.withOpacity(0.45)),
                    width: 10,
                  ),
                ),
                child: Center(
                  child: vpn.isConnecting
                      ? const CircularProgressIndicator(
                          color: AppColors.neonGreen,
                        )
                      : Icon(
                          showBlocked
                              ? Icons.block
                              : Icons.power_settings_new,
                          size: 74,
                          color: showBlocked
                              ? AppColors.danger
                              : showExpired
                                  ? Colors.orange
                                  : (vpn.isConnected
                                      ? Colors.white
                                      : AppColors.softGreen),
                        ),
                ),
              ),
            ),
          ),

          const SizedBox(height: 18),

          Text(
            showBlocked
                ? "BLOCKED"
                : showExpired
                    ? "RENEW UR PLUG"
                    : (vpn.isConnected
                        ? "CONNECTED"
                        : "DISCONNECTED"),
            style: TextStyle(
              fontSize: 26,
              fontWeight: FontWeight.w900,
              color: showBlocked
                  ? AppColors.danger
                  : showExpired
                      ? Colors.deepOrange
                      : (vpn.isConnected
                          ? AppColors.neonGreen
                          : AppColors.textMuted),
            ),
          ),

          const SizedBox(height: 12),

          if (vpn.isConnected)
            _buildPingCard()
          else
            Text(
              showBlocked
                  ? "Contact seller on WhatsApp"
                  : showExpired
                      ? "Renew your plug to continue"
                      : (vpn.isLinked
                          ? "Tap power to connect"
                          : "Send Device ID to seller to activate"),
              style: const TextStyle(
                color: AppColors.textMuted,
                fontWeight: FontWeight.w700,
              ),
            ),

          const SizedBox(height: 22),          if (vpn.isLinked)
            Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(20),
              ),
              child: Row(
                children: [
                  Container(
                    width: 46,
                    height: 46,
                    decoration: BoxDecoration(
                      color: const Color(0xFFE8ECFB),
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: const Icon(
                      Icons.public,
                      color: AppColors.brandBlue,
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          vpn.serverName,
                          style: const TextStyle(
                            fontWeight: FontWeight.w800,
                            fontSize: 16,
                            color: AppColors.textDark,
                          ),
                        ),
                        Text(
                          "${vpn.planName} (${vpn.network})",
                          style: const TextStyle(
                            color: AppColors.textMuted,
                            fontSize: 12,
                          ),
                        ),
                        Text(
                          "Valid: ${vpn.validUntil} (${vpn.daysLeft})",
                          style: const TextStyle(
                            color: AppColors.softGreen,
                            fontSize: 12,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            )
          else
            GestureDetector(
              onTap: showBlocked || showExpired
                  ? null
                  : _showDeviceIdDialog,
              child: Container(
                width: double.infinity,
                padding: const EdgeInsets.all(18),
                decoration: BoxDecoration(
                  color: Colors.white,
                  borderRadius: BorderRadius.circular(20),
                  border: Border.all(
                    color: showBlocked
                        ? AppColors.danger
                        : showExpired
                            ? Colors.orange
                            : AppColors.brandBlue.withOpacity(0.4),
                    width: 1.5,
                  ),
                ),
                child: Column(
                  children: [
                    Icon(
                      showBlocked
                          ? Icons.block
                          : showExpired
                              ? Icons.timer_off
                              : Icons.link,
                      color: showBlocked
                          ? AppColors.danger
                          : showExpired
                              ? Colors.orange
                              : AppColors.brandBlue,
                      size: 32,
                    ),
                    const SizedBox(height: 8),
                    Text(
                      showBlocked
                          ? "BLOCKED"
                          : showExpired
                              ? "RENEW UR PLUG"
                              : "NO ACTIVE PLUG",
                      style: TextStyle(
                        fontWeight: FontWeight.w900,
                        fontSize: 16,
                        color: showBlocked
                            ? AppColors.danger
                            : showExpired
                                ? Colors.deepOrange
                                : AppColors.textDark,
                      ),
                    ),
                    if (showBlocked || showExpired)
                      Padding(
                        padding: const EdgeInsets.only(top: 8),
                        child: Text(
                          showBlocked
                              ? "Your plug is blocked. Contact support on WhatsApp or Telegram."
                              : "Your plug has expired or data limit reached. Renew to continue.",
                          textAlign: TextAlign.center,
                          style: const TextStyle(
                            color: AppColors.textMuted,
                            fontSize: 12,
                          ),
                        ),
                      )
                    else ...[
                      const SizedBox(height: 4),
                      SelectableText(
                        "DEVICE ID: $_deviceId",
                        style: const TextStyle(
                          fontSize: 11,
                          fontFamily: 'monospace',
                          fontWeight: FontWeight.w700,
                          color: AppColors.brandBlue,
                        ),
                      ),
                      const SizedBox(height: 8),
                      const Text(
                        "Copy your Device ID and send it to your seller. Once plugged, tap Refresh.",
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          color: AppColors.textMuted,
                          fontSize: 12,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ),        ],
      ),
    );
  }
}
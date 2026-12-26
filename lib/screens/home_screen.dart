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
  String _plugSearch = "";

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
    // Render the restored account immediately; do not make the first screen
    // wait for a network request when the customer is offline.
    if (mounted) setState(() {});
    await widget.vpnService.refreshFromPanel();
    try {
      await widget.vpnService.loadServerProfiles();
    } catch (error) {
      widget.vpnService.addLog('Saved server profiles could not be loaded: $error');
    }
    if (widget.vpnService.autoConnect &&
        widget.vpnService.isPanelConnected &&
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
    if (!await launchUrl(uri, mode: LaunchMode.externalApplication)) {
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
      if (widget.vpnService.isBlocked || widget.vpnService.isExpired) {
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
        final disconnectFuture = widget.vpnService.disconnect();
        if (mounted) setState(() {});
        await disconnectFuture;
      } else {
        final connectFuture = widget.vpnService.connect();
        if (mounted) setState(() {});
        await connectFuture;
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
                      Clipboard.setData(ClipboardData(text: _deviceId));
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
  }

  @override
  Widget build(BuildContext context) {
    final vpn = widget.vpnService;
    final visiblePlugs = vpn.plugs.asMap().entries.where((entry) {
      final query = _plugSearch.trim().toLowerCase();
      if (query.isEmpty) return true;
      final plug = entry.value;
      return plug.plugName.toLowerCase().contains(query) ||
          plug.network.toLowerCase().contains(query) ||
          plug.hostNetwork.toLowerCase().contains(query);
    }).toList();
    final bool showBlocked = vpn.isBlocked;
    final bool showExpired = vpn.isExpired;
    final Color statusColor = showBlocked
        ? AppColors.danger
        : showExpired
            ? Colors.deepOrange
            : AppColors.brandBlue;

    return SingleChildScrollView(
      padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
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
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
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
                          : (vpn.isLinked ? (vpn.isPanelConnected ? "ACTIVE" : "ACTIVE · OFFLINE") : (vpn.isPanelConnected ? "PANEL LINKED · CONFIG NEEDED" : "NOT LINKED")),
                  style: TextStyle(
                    fontWeight: FontWeight.w800,
                    color: statusColor,
                    fontSize: 11,
                  ),
                ),
              ),
              IconButton(
                icon: const Icon(Icons.refresh, color: AppColors.textDark),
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
                            side: const BorderSide(color: AppColors.brandBlue),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(24),
                            ),
                            padding: const EdgeInsets.symmetric(vertical: 12),
                          ),
                          onPressed: () => _launchUrl(VpnService.adminWhatsApp),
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
                            side: const BorderSide(color: AppColors.brandBlue),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(24),
                            ),
                            padding: const EdgeInsets.symmetric(vertical: 12),
                          ),
                          onPressed: () => _launchUrl(VpnService.adminTelegram),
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
                  gradient: vpn.isConnected ? AppColors.ringGradient : null,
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
                          showBlocked ? Icons.block : Icons.power_settings_new,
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
                    : (vpn.isConnecting
                        ? "CONNECTING..."
                        : (vpn.isConnected ? "CONNECTED" : "DISCONNECTED")),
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
          const SizedBox(height: 6),
          Text(
            vpn.isConnecting
                ? (vpn.statusMessage.isNotEmpty
                    ? vpn.statusMessage
                    : "Starting VPN tunnel...")
                : (vpn.isConnected
                    ? (vpn.pingMs > 0
                        ? "VPN TUNNEL CONNECTED · ${vpn.pingMs} ms"
                        : "VPN TUNNEL CONNECTED")
                    : (vpn.statusMessage == "CONNECTION FAILED"
                        ? "The VPN server could not be verified. Check the subscription or try another server."
                        : (showBlocked
                            ? "Contact seller on WhatsApp"
                            : showExpired
                                ? "Renew your plug to continue"
                                : (vpn.isLinked
                                    ? (vpn.isPanelConnected
                                        ? "Tap power to connect"
                                        : "Saved account is available offline. Connect to a network to start the VPN.")
                                    : (vpn.isPanelConnected
                                        ? "Your account is active, but the plug configuration is missing. Contact the panel administrator."
                                        : "Send Device ID to seller to activate"))))),
            style: TextStyle(
              color: vpn.isConnected
                  ? AppColors.neonGreen
                  : AppColors.textMuted,
              fontWeight: FontWeight.w700,
            ),
          ),
          if (vpn.isLinked && !vpn.isConnected && !vpn.isConnecting)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: OutlinedButton.icon(
                onPressed: () async {
                  try {
                    setState(() {});
                    await vpn.reconnect();
                  } catch (error) {
                    if (mounted) {
                      ScaffoldMessenger.of(context).showSnackBar(
                        SnackBar(
                          content: Text("Reconnect failed: $error"),
                          backgroundColor: AppColors.danger,
                        ),
                      );
                    }
                  } finally {
                    if (mounted) setState(() {});
                  }
                },
                icon: const Icon(Icons.refresh),
                label: const Text("RETRY CONNECTION"),
              ),
            ),
          const SizedBox(height: 22),
          if (vpn.isLinked)
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(14),
              margin: const EdgeInsets.only(bottom: 12),
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(18),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (vpn.serverProfiles.isNotEmpty) ...[
                    const Text(
                      "VPN SERVER",
                      style: TextStyle(
                        fontWeight: FontWeight.w900,
                        color: AppColors.textMuted,
                        fontSize: 12,
                      ),
                    ),
                    const SizedBox(height: 10),
                    DropdownButtonFormField<String>(
                      value: vpn.serverProfiles.any((server) => server.id == vpn.selectedServerId)
                          ? vpn.selectedServerId
                          : null,
                      isExpanded: true,
                      decoration: const InputDecoration(
                        labelText: "Choose an authorised server",
                        border: OutlineInputBorder(),
                      ),
                      items: vpn.serverProfiles.map((server) {
                        final latency = vpn.serverLatencyMs[server.id];
                        return DropdownMenuItem<String>(
                          value: server.id,
                          child: Text(
                            latency == null ? server.name : "${server.name} · ${latency} ms",
                            overflow: TextOverflow.ellipsis,
                          ),
                        );
                      }).toList(),
                      onChanged: (id) async {
                        if (id == null || vpn.isConnecting) return;
                        try {
                          await vpn.selectServerProfile(id);
                          if (mounted) setState(() {});
                        } catch (error) {
                          if (mounted) {
                            ScaffoldMessenger.of(context).showSnackBar(
                              SnackBar(
                                content: Text("Server switch failed: $error"),
                                backgroundColor: AppColors.danger,
                              ),
                            );
                          }
                        }
                      },
                    ),
                    const SizedBox(height: 8),
                  ],
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      OutlinedButton.icon(
                        onPressed: vpn.isConnecting || vpn.serverProfiles.isEmpty
                            ? null
                            : () async {
                                try {
                                  await vpn.connectWithBestServer(vpn.serverProfiles);
                                  if (mounted) setState(() {});
                                  ScaffoldMessenger.of(context).showSnackBar(
                                    const SnackBar(content: Text("Best responsive server selected.")),
                                  );
                                } catch (error) {
                                  if (mounted) {
                                    ScaffoldMessenger.of(context).showSnackBar(
                                      SnackBar(
                                        content: Text("Server test failed: $error"),
                                        backgroundColor: AppColors.danger,
                                      ),
                                    );
                                  }
                                }
                              },
                        icon: const Icon(Icons.speed),
                        label: const Text("TEST BEST SERVER"),
                      ),
                      OutlinedButton.icon(
                        onPressed: vpn.isConnecting
                            ? null
                            : () async {
                                try {
                                  await vpn.refreshSubscription();
                                  await vpn.loadServerProfiles();
                                  if (mounted) setState(() {});
                                  ScaffoldMessenger.of(context).showSnackBar(
                                    const SnackBar(content: Text("Subscription refreshed.")),
                                  );
                                } catch (error) {
                                  if (mounted) {
                                    ScaffoldMessenger.of(context).showSnackBar(
                                      SnackBar(
                                        content: Text("Subscription refresh failed: $error"),
                                        backgroundColor: AppColors.danger,
                                      ),
                                    );
                                  }
                                }
                              },
                        icon: const Icon(Icons.sync),
                        label: const Text("REFRESH SUBSCRIPTION"),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          if (vpn.isLinked && vpn.plugs.length > 1)
            Container(
              padding: const EdgeInsets.all(14),
              margin: const EdgeInsets.only(bottom: 12),
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(20),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    "YOUR PLUGS",
                    style: TextStyle(
                      fontWeight: FontWeight.w900,
                      color: AppColors.textMuted,
                      fontSize: 12,
                    ),
                  ),
                  const SizedBox(height: 10),
                  if (vpn.plugs.length > 2)
                    TextField(
                      onChanged: (value) => setState(() => _plugSearch = value),
                      decoration: InputDecoration(
                        hintText: "Search your plugs",
                        prefixIcon: const Icon(Icons.search),
                        isDense: true,
                        border: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(12),
                        ),
                      ),
                    ),
                  if (vpn.plugs.length > 2) const SizedBox(height: 10),
                  if (visiblePlugs.isEmpty)
                    const Padding(
                      padding: EdgeInsets.symmetric(vertical: 12),
                      child: Text("No matching plugs found."),
                    ),
                  ...visiblePlugs.map((entry) {
                    final i = entry.key;
                    final p = entry.value;
                    final selected = i == vpn.selectedPlugIndex;
                    return InkWell(
                      onTap: () {
                        if (vpn.isConnected || vpn.isConnecting) {
                          ScaffoldMessenger.of(context).showSnackBar(
                            const SnackBar(
                              content: Text("Disconnect before switching plugs."),
                            ),
                          );
                          return;
                        }
                        vpn.selectPlug(i);
                        setState(() {});
                      },
                      child: Container(
                        margin: const EdgeInsets.only(bottom: 8),
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(
                          color: selected
                              ? const Color(0xFFE8ECFB)
                              : Colors.transparent,
                          borderRadius: BorderRadius.circular(12),
                          border: Border.all(
                            color: selected
                                ? AppColors.brandBlue
                                : AppColors.brandBlue.withOpacity(0.15),
                          ),
                        ),
                        child: Row(
                          children: [
                            Icon(
                              selected
                                  ? Icons.radio_button_checked
                                  : Icons.radio_button_off,
                              color: AppColors.brandBlue,
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    p.plugName,
                                    style: const TextStyle(
                                      fontWeight: FontWeight.w800,
                                      color: AppColors.textDark,
                                    ),
                                  ),
                                  Text(
                                    "${p.network} · PIN: ${p.pin}",
                                    style: const TextStyle(
                                      fontSize: 11,
                                      color: AppColors.textMuted,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                            IconButton(
                              icon: const Icon(
                                Icons.copy,
                                size: 16,
                                color: AppColors.brandBlue,
                              ),
                              onPressed: () {
                                Clipboard.setData(ClipboardData(text: p.pin));
                                ScaffoldMessenger.of(context).showSnackBar(
                                  const SnackBar(
                                    content: Text("PIN copied"),
                                    backgroundColor: AppColors.neonGreen,
                                  ),
                                );
                              },
                            ),
                          ],
                        ),
                      ),
                    );
                  }),
                ],
              ),
            ),
          if (vpn.isLinked)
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
                    child: const Icon(Icons.public, color: AppColors.brandBlue),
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
                          vpn.accountType == 'trial' ? 'TRIAL ACCOUNT' : 'SUBSCRIPTION',
                          style: const TextStyle(
                            color: AppColors.brandBlue,
                            fontSize: 11,
                            fontWeight: FontWeight.w900,
                          ),
                        ),
                        if (vpn.plugPin.isNotEmpty)
                          Row(
                            children: [
                              const Icon(
                                Icons.pin,
                                size: 14,
                                color: AppColors.brandBlue,
                              ),
                              const SizedBox(width: 4),
                              Text(
                                "PIN: ${vpn.plugPin}",
                                style: const TextStyle(
                                  color: AppColors.brandBlue,
                                  fontSize: 12,
                                  fontWeight: FontWeight.w800,
                                ),
                              ),
                              IconButton(
                                icon: const Icon(
                                  Icons.copy,
                                  size: 14,
                                  color: AppColors.brandBlue,
                                ),
                                padding: EdgeInsets.zero,
                                constraints: const BoxConstraints(),
                                onPressed: () {
                                  Clipboard.setData(
                                    ClipboardData(text: vpn.plugPin),
                                  );
                                  ScaffoldMessenger.of(context).showSnackBar(
                                    const SnackBar(
                                      content: Text("PIN copied"),
                                      backgroundColor: AppColors.neonGreen,
                                    ),
                                  );
                                },
                              ),
                            ],
                          ),
                      ],
                    ),
                  ),
                ],
              ),
            )
          else
            GestureDetector(
              onTap: showBlocked || showExpired ? null : _showDeviceIdDialog,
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
            ),
        ],
      ),
    );
  }
}
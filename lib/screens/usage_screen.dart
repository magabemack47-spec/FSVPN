import 'package:flutter/material.dart';
import '../theme/app_colors.dart';
import '../services/vpn_service.dart';

class UsageScreen extends StatelessWidget {
  final VpnService vpnService;
  const UsageScreen({super.key, required this.vpnService});

  @override
  Widget build(BuildContext context) {
    if (!vpnService.isLinked) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Text(
            vpnService.isBlocked
                ? "BLOCKED\n\nContact your seller."
                : vpnService.isExpired
                    ? "RENEW UR PLUG\n\nYour plug has expired or data limit reached."
                    : "NO ACTIVE PLUG\n\nActivate your device first to see usage and announcements.",
            textAlign: TextAlign.center,
            style: TextStyle(
              color: vpnService.isBlocked || vpnService.isExpired ? AppColors.danger : AppColors.textMuted,
              fontWeight: FontWeight.w700,
            ),
          ),
        ),
      );
    }

    final used = vpnService.dataUsedGB;
    final limit = vpnService.dataLimitGB;
    final progress = limit > 0 ? (used / limit).clamp(0.0, 1.0) : 0.0;

    return SingleChildScrollView(
      padding: const EdgeInsets.all(18),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text("USAGE", style: TextStyle(fontSize: 26, fontWeight: FontWeight.w900, color: AppColors.textDark)),
          const SizedBox(height: 18),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(18),
            decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(20)),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text("DATA USED", style: TextStyle(color: AppColors.textMuted, fontWeight: FontWeight.w700)),
                const SizedBox(height: 6),
                Text(
                  "${used.toStringAsFixed(2)} GB of ${limit.toStringAsFixed(1)} GB",
                  style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w900, color: AppColors.textDark),
                ),
                const SizedBox(height: 10),
                ClipRRect(
                  borderRadius: BorderRadius.circular(10),
                  child: LinearProgressIndicator(value: progress, minHeight: 8, backgroundColor: const Color(0xFFE5E7EB), color: AppColors.brandBlue),
                ),
              ],
            ),
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              Expanded(child: _card("EXPIRES", vpnService.validUntil.isEmpty ? "Active" : vpnService.validUntil, vpnService.daysLeft)),
              const SizedBox(width: 10),
              Expanded(child: _card("PLUG", "${vpnService.planName} (${vpnService.network})", "Active")),
            ],
          ),
          const SizedBox(height: 18),
          const Text("FROM THE OWNER", style: TextStyle(color: AppColors.textMuted, fontWeight: FontWeight.w900, fontSize: 12)),
          const SizedBox(height: 10),
          if (vpnService.announcements.isEmpty)
            const Text("No announcements.", style: TextStyle(color: AppColors.textMuted))
          else
            ...vpnService.announcements.map(
              (a) => Container(
                margin: const EdgeInsets.only(bottom: 10),
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(14)),
                child: Row(
                  children: [
                    const Icon(Icons.campaign_outlined, color: AppColors.brandBlue),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Text("From The Owner", style: TextStyle(fontWeight: FontWeight.w800, color: AppColors.textDark)),
                          if (a.body.isNotEmpty) Text(a.body, style: const TextStyle(color: AppColors.textMuted, fontSize: 12)),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }

  Widget _card(String title, String main, String sub) {
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(18)),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(title, style: const TextStyle(color: AppColors.textMuted, fontWeight: FontWeight.w700, fontSize: 12)),
          const SizedBox(height: 6),
          Text(main, style: const TextStyle(fontWeight: FontWeight.w900, fontSize: 16, color: AppColors.textDark)),
          Text(sub, style: const TextStyle(color: AppColors.textMuted, fontSize: 12)),
        ],
      ),
    );
  }
}

import 'package:flutter/material.dart';
import '../theme/app_colors.dart';
import '../services/vpn_service.dart';

class UsageScreen extends StatefulWidget {
  final VpnService vpnService;

  const UsageScreen({
    super.key,
    required this.vpnService,
  });

  @override
  State<UsageScreen> createState() => _UsageScreenState();
}

class _UsageScreenState extends State<UsageScreen> {
  final TextEditingController _trialCodeController = TextEditingController();
  bool _redeemingTrial = false;

  @override
  void dispose() {
    _trialCodeController.dispose();
    super.dispose();
  }

  Future<void> _redeemTrial() async {
    if (_redeemingTrial) return;
    setState(() => _redeemingTrial = true);
    try {
      await widget.vpnService.redeemTrialCode(_trialCodeController.text);
      _trialCodeController.clear();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Trial activated successfully.')),
      );
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(error.toString().replaceFirst('Exception: ', ''))),
      );
    } finally {
      if (mounted) setState(() => _redeemingTrial = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final vpnService = widget.vpnService;
    if (!vpnService.isLinked) {
      final blocked = vpnService.isBlocked;
      final expired = vpnService.isExpired;

      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                blocked
                    ? Icons.block_rounded
                    : expired
                        ? Icons.event_busy_rounded
                        : Icons.lock_outline_rounded,
                size: 58,
                color: blocked || expired
                    ? AppColors.danger
                    : AppColors.brandBlue,
              ),
              const SizedBox(height: 16),
              Text(
                blocked
                    ? 'ACCOUNT BLOCKED'
                    : expired
                        ? 'PLUG EXPIRED'
                        : 'NO ACTIVE PLUG',
                textAlign: TextAlign.center,
                style: const TextStyle(
                  fontSize: 21,
                  fontWeight: FontWeight.w900,
                  color: AppColors.textDark,
                ),
              ),
              const SizedBox(height: 8),
              Text(
                blocked
                    ? 'Contact your reseller or the owner for assistance.'
                    : expired
                        ? 'Your plug has expired or its data limit has been reached.'
                        : 'Activate your device first to view your usage information.',
                textAlign: TextAlign.center,
                style: const TextStyle(
                  color: AppColors.textMuted,
                  height: 1.5,
                ),
              ),
              if (!blocked && !expired) ...[
                const SizedBox(height: 22),
                TextField(
                  controller: _trialCodeController,
                  textCapitalization: TextCapitalization.characters,
                  maxLength: 12,
                  decoration: const InputDecoration(
                    labelText: 'Trial code',
                    hintText: 'Enter your 12-character code',
                    border: OutlineInputBorder(),
                    counterText: '',
                  ),
                ),
                const SizedBox(height: 10),
                SizedBox(
                  width: double.infinity,
                  child: ElevatedButton(
                    onPressed: _redeemingTrial ? null : _redeemTrial,
                    child: _redeemingTrial
                        ? const SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Text('REDEEM TRIAL CODE'),
                  ),
                ),
              ],
            ],
          ),
        ),
      );
    }

    final used = vpnService.dataUsedGB;
    final limit = vpnService.dataLimitGB;
    final progress = limit > 0
        ? (used / limit).clamp(0.0, 1.0)
        : 0.0;

    final remaining = limit > 0
        ? (limit - used).clamp(0.0, limit)
        : 0.0;

    return SingleChildScrollView(
      padding: const EdgeInsets.all(18),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text(
            'MY USAGE',
            style: TextStyle(
              fontSize: 26,
              fontWeight: FontWeight.w900,
              color: AppColors.textDark,
            ),
          ),
          const SizedBox(height: 5),
          const Text(
            'Your FS VPN account overview',
            style: TextStyle(
              fontSize: 13,
              color: AppColors.textMuted,
            ),
          ),
          const SizedBox(height: 20),

          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(20),
            decoration: BoxDecoration(
              color: AppColors.deepBlue,
              borderRadius: BorderRadius.circular(22),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Row(
                  children: [
                    Icon(
                      Icons.data_usage_rounded,
                      color: Colors.white70,
                    ),
                    SizedBox(width: 9),
                    Text(
                      'DATA CONSUMPTION',
                      style: TextStyle(
                        color: Colors.white70,
                        fontWeight: FontWeight.w800,
                        fontSize: 12,
                        letterSpacing: 1,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 18),
                Text(
                  '${used.toStringAsFixed(2)} GB',
                  style: const TextStyle(
                    color: Colors.white,
                    fontSize: 32,
                    fontWeight: FontWeight.w900,
                  ),
                ),
                const SizedBox(height: 4),
                Text(
                  limit > 0
                      ? 'Used from ${limit.toStringAsFixed(2)} GB'
                      : 'Data limit unavailable',
                  style: const TextStyle(
                    color: Colors.white70,
                    fontSize: 13,
                  ),
                  const SizedBox(height: 4),
                  Text(
                    vpnService.trafficStatsAvailable
                        ? 'Metering: active tunnel counters'
                        : vpnService.isConnected
                            ? 'Waiting for tunnel traffic counters'
                            : 'Usage updates when tunnel counters are reported',
                    style: const TextStyle(
                      color: Colors.white70,
                      fontSize: 12,
                    ),
                  ),
                ),
                const SizedBox(height: 18),
                ClipRRect(
                  borderRadius: BorderRadius.circular(20),
                  child: LinearProgressIndicator(
                    value: limit > 0 ? progress : null,
                    minHeight: 10,
                    backgroundColor: Colors.white24,
                    color: AppColors.neonGreen,
                  ),
                ),
                const SizedBox(height: 12),
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    const Text(
                      'Usage',
                      style: TextStyle(color: Colors.white70),
                    ),
                    Text(
                      limit > 0
                          ? '${(progress * 100).toStringAsFixed(1)}%'
                          : 'Unavailable',
                      style: const TextStyle(
                        color: Colors.white,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),

          const SizedBox(height: 14),
          Row(
            children: [
              Expanded(
                child: _infoCard(
                  icon: Icons.download_done_rounded,
                  title: 'DATA LEFT',
                  value: limit > 0
                      ? '${remaining.toStringAsFixed(2)} GB'
                      : 'Unavailable',
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: _infoCard(
                  icon: Icons.calendar_month_rounded,
                  title: 'DAYS LEFT',
                  value: vpnService.daysLeft,
                ),
              ),
            ],
          ),

          const SizedBox(height: 14),

          Row(
            children: [
              Expanded(
                child: _infoCard(
                  icon: Icons.wifi_rounded,
                  title: 'NETWORK',
                  value: vpnService.network.isEmpty
                      ? 'Not set'
                      : vpnService.network,
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: _infoCard(
                  icon: Icons.workspace_premium_outlined,
                  title: 'PLAN',
                  value: vpnService.planName.isEmpty
                      ? 'Not set'
                      : vpnService.planName,
                ),
              ),
            ],
          ),

          const SizedBox(height: 14),

          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(17),
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(18),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Row(
                  children: [
                    Icon(
                      Icons.event_available_rounded,
                      color: AppColors.brandBlue,
                    ),
                    SizedBox(width: 9),
                    Text(
                      'SUBSCRIPTION DETAILS',
                      style: TextStyle(
                        fontWeight: FontWeight.w900,
                        color: AppColors.textDark,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 15),
                _detailRow(
                  'Expiry date',
                  vpnService.validUntil.isEmpty
                      ? 'Not available'
                      : vpnService.validUntil,
                ),
                const Divider(height: 22),
                _detailRow(
                  'Subscription status',
                  vpnService.isLinked ? 'Active' : 'Inactive',
                ),
                const Divider(height: 22),
                _detailRow(
                  'Data used',
                  '${used.toStringAsFixed(2)} GB',
                ),
              ],
            ),
          ),

          const SizedBox(height: 22),

          const Text(
            'FROM THE OWNER',
            style: TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.w900,
              color: AppColors.textMuted,
              letterSpacing: 1,
            ),
          ),
          const SizedBox(height: 12),

          if (vpnService.announcements.isEmpty)
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(18),
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(16),
              ),
              child: const Row(
                children: [
                  Icon(
                    Icons.campaign_outlined,
                    color: AppColors.textMuted,
                  ),
                  SizedBox(width: 12),
                  Expanded(
                    child: Text(
                      'There are no announcements at the moment.',
                      style: TextStyle(
                        color: AppColors.textMuted,
                      ),
                    ),
                  ),
                ],
              ),
            )
          else
            ...vpnService.announcements.map(
              (announcement) => Container(
                width: double.infinity,
                margin: const EdgeInsets.only(bottom: 10),
                padding: const EdgeInsets.all(15),
                decoration: BoxDecoration(
                  color: Colors.white,
                  borderRadius: BorderRadius.circular(16),
                ),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Icon(
                      Icons.campaign_rounded,
                      color: AppColors.brandBlue,
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Text(
                        announcement.body.isEmpty
                            ? 'Announcement'
                            : announcement.body,
                        style: const TextStyle(
                          color: AppColors.textDark,
                          height: 1.5,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),

          const SizedBox(height: 20),

          const Center(
            child: Text(
              'FS VPN',
              style: TextStyle(
                color: AppColors.textMuted,
                fontWeight: FontWeight.w900,
                letterSpacing: 2,
              ),
            ),
          ),
          const SizedBox(height: 8),
        ],
      ),
    );
  }

  Widget _infoCard({
    required IconData icon,
    required String title,
    required String value,
  }) {
    return Container(
      padding: const EdgeInsets.all(15),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(18),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(
            icon,
            color: AppColors.brandBlue,
            size: 22,
          ),
          const SizedBox(height: 12),
          Text(
            title,
            style: const TextStyle(
              color: AppColors.textMuted,
              fontWeight: FontWeight.w800,
              fontSize: 11,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            value,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(
              color: AppColors.textDark,
              fontWeight: FontWeight.w900,
              fontSize: 15,
            ),
          ),
        ],
      ),
    );
  }

  Widget _detailRow(String title, String value) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      children: [
        Expanded(
          child: Text(
            title,
            style: const TextStyle(
              color: AppColors.textMuted,
              fontSize: 13,
            ),
          ),
        ),
        const SizedBox(width: 12),
        Flexible(
          child: Text(
            value,
            textAlign: TextAlign.right,
            style: const TextStyle(
              color: AppColors.textDark,
              fontWeight: FontWeight.w800,
              fontSize: 13,
            ),
          ),
        ),
      ],
    );
  }
}

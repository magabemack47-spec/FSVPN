import 'package:flutter/material.dart';

import '../theme/app_colors.dart';
import '../services/vpn_service.dart';

class LogsScreen extends StatelessWidget {
  final VpnService vpnService;

  const LogsScreen({
    super.key,
    required this.vpnService,
  });

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(18, 18, 18, 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Expanded(
                child: Text(
                  'CONNECTION LOGS',
                  style: TextStyle(
                    fontSize: 25,
                    fontWeight: FontWeight.w900,
                    color: AppColors.textDark,
                  ),
                ),
              ),
              TextButton.icon(
                onPressed: vpnService.clearLogs,
                icon: const Icon(Icons.delete_sweep_outlined),
                label: const Text('CLEAR'),
              ),
            ],
          ),
          const SizedBox(height: 5),
          const Text(
            'Live diagnostic messages from FS VPN',
            style: TextStyle(
              fontSize: 12,
              color: AppColors.textMuted,
            ),
          ),
          const SizedBox(height: 17),

          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: AppColors.deepBlue,
              borderRadius: BorderRadius.circular(17),
            ),
            child: const Row(
              children: [
                Icon(
                  Icons.terminal_rounded,
                  color: AppColors.neonGreen,
                  size: 25,
                ),
                SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'FS VPN DIAGNOSTICS',
                        style: TextStyle(
                          color: Colors.white,
                          fontWeight: FontWeight.w900,
                          fontSize: 13,
                        ),
                      ),
                      SizedBox(height: 4),
                      Text(
                        'Connection and service events',
                        style: TextStyle(
                          color: Colors.white70,
                          fontSize: 11,
                        ),
                      ),
                    ],
                  ),
                ),
                Icon(
                  Icons.circle,
                  color: AppColors.neonGreen,
                  size: 10,
                ),
              ],
            ),
          ),

          const SizedBox(height: 14),

          Expanded(
            child: StreamBuilder<List<String>>(
              stream: vpnService.logStream,
              initialData: vpnService.liveLogs,
              builder: (context, snapshot) {
                final logs = snapshot.data ?? [];

                if (snapshot.hasError) {
                  return _emptyState(
                    Icons.error_outline_rounded,
                    'LOG STREAM UNAVAILABLE',
                    'Unable to read live diagnostic messages.',
                  );
                }

                if (logs.isEmpty) {
                  return _emptyState(
                    Icons.receipt_long_outlined,
                    'NO LOGS YET',
                    'Connection and service messages will appear here when available.',
                  );
                }

                return Container(
                  decoration: BoxDecoration(
                    color: Colors.white,
                    borderRadius: BorderRadius.circular(17),
                  ),
                  clipBehavior: Clip.antiAlias,
                  child: ListView.separated(
                    padding: const EdgeInsets.all(12),
                    itemCount: logs.length,
                    separatorBuilder: (_, __) => const Divider(
                      height: 14,
                      color: Color(0xFFE5E7EB),
                    ),
                    itemBuilder: (context, index) {
                      final log = logs[index];
                      return _logItem(log);
                    },
                  ),
                );
              },
            ),
          ),
        ],
      ),
    );
  }

  Widget _emptyState(
    IconData icon,
    String title,
    String message,
  ) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              icon,
              size: 48,
              color: AppColors.textMuted,
            ),
            const SizedBox(height: 13),
            Text(
              title,
              textAlign: TextAlign.center,
              style: const TextStyle(
                color: AppColors.textDark,
                fontWeight: FontWeight.w900,
              ),
            ),
            const SizedBox(height: 7),
            Text(
              message,
              textAlign: TextAlign.center,
              style: const TextStyle(
                color: AppColors.textMuted,
                fontSize: 12,
                height: 1.5,
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _logItem(String message) {
    final lower = message.toLowerCase();

    Color indicator = AppColors.brandBlue;
    IconData icon = Icons.info_outline_rounded;

    if (lower.contains('error') ||
        lower.contains('failed') ||
        lower.contains('exception')) {
      indicator = AppColors.danger;
      icon = Icons.error_outline_rounded;
    } else if (lower.contains('connected') ||
        lower.contains('success')) {
      indicator = AppColors.softGreen;
      icon = Icons.check_circle_outline_rounded;
    } else if (lower.contains('disconnect')) {
      indicator = Colors.orange;
      icon = Icons.link_off_rounded;
    }

    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(top: 2),
          child: Icon(
            icon,
            color: indicator,
            size: 18,
          ),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: SelectableText(
            message,
            style: const TextStyle(
              fontFamily: 'monospace',
              fontSize: 12,
              height: 1.5,
              color: AppColors.textDark,
            ),
          ),
        ),
      ],
    );
  }
}
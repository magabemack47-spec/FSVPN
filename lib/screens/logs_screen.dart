import 'package:flutter/material.dart';
import '../theme/app_colors.dart';
import '../services/vpn_service.dart';

class LogsScreen extends StatelessWidget {
  final VpnService vpnService;
  const LogsScreen({super.key, required this.vpnService});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.all(18),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text("LOGS", style: TextStyle(fontSize: 26, fontWeight: FontWeight.w900, color: AppColors.textDark)),
          const SizedBox(height: 14),
          Expanded(
            child: StreamBuilder<List<String>>(
              stream: vpnService.logStream,
              initialData: vpnService.liveLogs,
              builder: (context, snapshot) {
                final logs = snapshot.data ?? [];
                if (logs.isEmpty) {
                  return const Center(
                    child: Text(
                      "NO LOGS\n\nLive logs will appear here when you connect.",
                      textAlign: TextAlign.center,
                      style: TextStyle(color: AppColors.textMuted, fontWeight: FontWeight.w700),
                    ),
                  );
                }
                return ListView.separated(
                  itemCount: logs.length,
                  separatorBuilder: (_, __) => const SizedBox(height: 8),
                  itemBuilder: (_, i) => Container(
                    width: double.infinity,
                    padding: const EdgeInsets.all(14),
                    decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(14)),
                    child: Text(logs[i], style: const TextStyle(fontFamily: 'monospace', color: AppColors.textDark, fontSize: 13)),
                  ),
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}

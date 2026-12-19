import 'package:flutter/material.dart';
import '../theme/app_colors.dart';
import '../services/vpn_service.dart';

class UsageScreen extends StatelessWidget {
  final VpnService vpnService;
  const UsageScreen({super.key, required this.vpnService});

  @override
  Widget build(BuildContext context) {
    return SingleChildScrollView(
      padding: const EdgeInsets.all(18),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text("Usage", style: TextStyle(fontSize: 26, fontWeight: FontWeight.w800, color: AppColors.textDark)),
          const SizedBox(height: 18),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceAround,
            children: [
              _ringUsage(title: "Today", big: "0 B", sub: "/ 5.00 GB", bottom: "resets in 4h", progress: 0.02),
              _ringUsage(title: "This week", big: "2.15 GB", sub: "/ 25.0 GB", bottom: "resets Wed", progress: 0.09),
            ],
          ),
          const SizedBox(height: 18),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(18),
            decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(20)),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text("Today", style: TextStyle(color: AppColors.textMuted, fontWeight: FontWeight.w600)),
                const SizedBox(height: 6),
                const Row(
                  crossAxisAlignment: CrossAxisAlignment.baseline,
                  textBaseline: TextBaseline.alphabetic,
                  children: [
                    Text("0 GB", style: TextStyle(fontSize: 28, fontWeight: FontWeight.w900, color: AppColors.textDark)),
                    SizedBox(width: 6),
                    Text("of 5 GB", style: TextStyle(fontWeight: FontWeight.w700, color: AppColors.textMuted)),
                  ],
                ),
                const SizedBox(height: 10),
                ClipRRect(
                  borderRadius: BorderRadius.circular(10),
                  child: const LinearProgressIndicator(value: 0.02, minHeight: 8, backgroundColor: Color(0xFFE5E7EB), color: AppColors.brandBlue),
                ),
                const SizedBox(height: 10),
                const Text("5 GB left. Starts again at 02:00.", style: TextStyle(color: AppColors.textMuted, fontSize: 13, fontWeight: FontWeight.w600)),
              ],
            ),
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              Expanded(child: _smallCard(title: "Valid through", main: "23 Dec", sub: "5 days left")),
              const SizedBox(width: 10),
              Expanded(child: _smallCard(title: "Devices", main: "1 of 1", sub: "this phone")),
            ],
          ),
          const SizedBox(height: 12),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(18),
            decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(20)),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Container(
                      width: 40,
                      height: 40,
                      decoration: BoxDecoration(color: const Color(0xFFE8ECFB), borderRadius: BorderRadius.circular(12)),
                      child: const Icon(Icons.vpn_key_outlined, color: AppColors.brandBlue, size: 20),
                    ),
                    const SizedBox(width: 12),
                    const Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text("Trial code", style: TextStyle(fontWeight: FontWeight.w800, color: AppColors.textDark)),
                          SizedBox(height: 2),
                          Text("Have a trial code? Save it now and it will start automatically when your current plan ends.", style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 14),
                SizedBox(
                  width: double.infinity,
                  child: OutlinedButton(
                    style: OutlinedButton.styleFrom(
                      side: const BorderSide(color: AppColors.brandBlue),
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
                      padding: const EdgeInsets.symmetric(vertical: 13),
                    ),
                    onPressed: () {},
                    child: const Text("Enter trial code", style: TextStyle(color: AppColors.brandBlue, fontWeight: FontWeight.w700)),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 18),
          const Text("This session", style: TextStyle(color: AppColors.textMuted, fontWeight: FontWeight.w700, fontSize: 13)),
          const SizedBox(height: 10),
          _sessionRow(Icons.arrow_downward, "Downloaded", "102 MB since 19:28"),
          const SizedBox(height: 12),
          _sessionRow(Icons.arrow_upward, "Uploaded", "18 MB since 19:28"),
          const SizedBox(height: 18),
          const Text("From your seller", style: TextStyle(color: AppColors.textMuted, fontWeight: FontWeight.w700, fontSize: 13)),
          const SizedBox(height: 10),
          const Row(
            children: [
              Icon(Icons.campaign_outlined, color: AppColors.textMuted),
              SizedBox(width: 12),
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text("Prepare Backup Data", style: TextStyle(fontWeight: FontWeight.w800, color: AppColors.textDark)),
                  Text("19 Dec", style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                ],
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _ringUsage({required String title, required String big, required String sub, required String bottom, required double progress}) {
    return Column(
      children: [
        Text(title, style: const TextStyle(color: AppColors.textMuted, fontWeight: FontWeight.w600)),
        const SizedBox(height: 8),
        Stack(
          alignment: Alignment.center,
          children: [
            SizedBox(
              width: 110,
              height: 110,
              child: CircularProgressIndicator(value: progress, strokeWidth: 8, backgroundColor: const Color(0xFFE5E7EB), color: AppColors.neonGreen),
            ),
            Column(
              children: [
                Text(big, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 17, color: AppColors.textDark)),
                Text(sub, style: const TextStyle(fontSize: 11, color: AppColors.textMuted)),
              ],
            ),
          ],
        ),
        const SizedBox(height: 8),
        Text(bottom, style: const TextStyle(color: AppColors.textMuted, fontSize: 12)),
      ],
    );
  }

  Widget _smallCard({required String title, required String main, required String sub}) {
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(18)),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(title, style: const TextStyle(color: AppColors.textMuted, fontWeight: FontWeight.w600, fontSize: 12)),
          const SizedBox(height: 6),
          Row(
            crossAxisAlignment: CrossAxisAlignment.baseline,
            textBaseline: TextBaseline.alphabetic,
            children: [
              Text(main, style: const TextStyle(fontWeight: FontWeight.w900, fontSize: 19, color: AppColors.textDark)),
              const SizedBox(width: 6),
              Expanded(child: Text(sub, style: const TextStyle(color: AppColors.textMuted, fontSize: 12))),
            ],
          ),
        ],
      ),
    );
  }

  Widget _sessionRow(IconData icon, String title, String sub) {
    return Row(
      children: [
        Icon(icon, color: AppColors.textMuted),
        const SizedBox(width: 12),
        Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(title, style: const TextStyle(fontWeight: FontWeight.w800, color: AppColors.textDark, fontSize: 15)),
            Text(sub, style: const TextStyle(color: AppColors.textMuted, fontSize: 12)),
          ],
        ),
      ],
    );
  }
}
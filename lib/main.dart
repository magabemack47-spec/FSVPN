import 'package:flutter/material.dart';
import 'theme/app_colors.dart';
import 'services/vpn_service.dart';
import 'screens/home_screen.dart';
import 'screens/usage_screen.dart';
import 'screens/logs_screen.dart';
import 'screens/settings_screen.dart';

void main() => runApp(const FsVpnApp());

class FsVpnApp extends StatelessWidget {
  const FsVpnApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'FS VPN',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        brightness: Brightness.light,
        scaffoldBackgroundColor: AppColors.bgLight,
        primaryColor: AppColors.brandBlue,
        fontFamily: 'Roboto',
      ),
      home: const MainShell(),
    );
  }
}

class MainShell extends StatefulWidget {
  const MainShell({super.key});

  @override
  State<MainShell> createState() => _MainShellState();
}

class _MainShellState extends State<MainShell> {
  int _index = 0;
  final VpnService _vpn = VpnService();

  @override
  void initState() {
    super.initState();
    _checkUpdate();
  }

  Future<void> _checkUpdate() async {
    final update = await _vpn.checkForUpdate();
    if (update != null && mounted) {
      showDialog(
        context: context,
        barrierDismissible: false,
        builder: (ctx) => AlertDialog(
          backgroundColor: Colors.white,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
          title: const Text("New Update Available",
              style: TextStyle(fontWeight: FontWeight.w900)),
          content: Text(
            "Version ${update['latest']} is available.\n\n${update['notes'] ?? ''}",
            style: const TextStyle(color: AppColors.textDark),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: const Text("LATER"),
            ),
            ElevatedButton(
              style: ElevatedButton.styleFrom(
                backgroundColor: AppColors.brandBlue,
                foregroundColor: Colors.white,
              ),
              onPressed: () async {
                Navigator.pop(ctx);
                await _vpn.openUpdateUrl(update['url']);
              },
              child: const Text("UPDATE"),
            ),
          ],
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final pages = [
      HomeScreen(vpnService: _vpn),
      UsageScreen(vpnService: _vpn),
      LogsScreen(vpnService: _vpn),
      SettingsScreen(vpnService: _vpn),
    ];

    return Scaffold(
      backgroundColor: AppColors.bgLight,
      body: SafeArea(child: pages[_index]),
      bottomNavigationBar: NavigationBar(
        backgroundColor: Colors.white,
        selectedIndex: _index,
        onDestinationSelected: (i) => setState(() => _index = i),
        indicatorColor: AppColors.brandBlue.withOpacity(0.15),
        destinations: const [
          NavigationDestination(
              icon: Icon(Icons.home_outlined),
              selectedIcon: Icon(Icons.home, color: AppColors.brandBlue),
              label: 'Home'),
          NavigationDestination(
              icon: Icon(Icons.bar_chart_outlined),
              selectedIcon: Icon(Icons.bar_chart, color: AppColors.brandBlue),
              label: 'Usage'),
          NavigationDestination(
              icon: Icon(Icons.article_outlined),
              selectedIcon: Icon(Icons.article, color: AppColors.brandBlue),
              label: 'Logs'),
          NavigationDestination(
              icon: Icon(Icons.tune_outlined),
              selectedIcon: Icon(Icons.tune, color: AppColors.brandBlue),
              label: 'Settings'),
        ],
      ),
    );
  }
}
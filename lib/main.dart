
import 'package:flutter/material.dart';

import 'theme/app_colors.dart';
import 'services/vpn_service.dart';
import 'screens/home_screen.dart';
import 'screens/usage_screen.dart';
import 'screens/logs_screen.dart';
import 'screens/settings_screen.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const FsVpnApp());
}

class FsVpnApp extends StatelessWidget {
  const FsVpnApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'FS VPN',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        useMaterial3: true,
        brightness: Brightness.light,
        scaffoldBackgroundColor: AppColors.bgLight,
        primaryColor: AppColors.brandBlue,
        colorScheme: ColorScheme.fromSeed(
          seedColor: AppColors.brandBlue,
          brightness: Brightness.light,
        ),
        fontFamily: 'Roboto',
        appBarTheme: const AppBarTheme(
          backgroundColor: AppColors.bgLight,
          foregroundColor: AppColors.deepBlue,
          elevation: 0,
          centerTitle: false,
        ),
        navigationBarTheme: NavigationBarThemeData(
          backgroundColor: Colors.white,
          indicatorColor: AppColors.brandBlue.withOpacity(0.14),
          labelTextStyle: WidgetStateProperty.resolveWith(
            (states) => TextStyle(
              fontSize: 11,
              fontWeight: states.contains(WidgetState.selected)
                  ? FontWeight.w900
                  : FontWeight.w600,
            ),
          ),
        ),
        snackBarTheme: SnackBarThemeData(
          behavior: SnackBarBehavior.floating,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(14),
          ),
        ),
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

  late final VpnService _vpn;

  @override
  void initState() {
    super.initState();
    _vpn = VpnService();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _checkForUpdates();
    });
  }

  Future<void> _checkForUpdates() async {
    await Future.delayed(const Duration(seconds: 2));
    if (!mounted) return;

    final update = await _vpn.checkForUpdate();
    if (!mounted || update == null) return;

    final version = update['latest_version']?.toString() ?? 'New version';
    final build = update['latest_build']?.toString() ?? '';
    final notes = update['release_notes']?.toString() ?? '';
    final apkUrl = update['apk_url']?.toString() ?? '';
    final required = update['update_required'] == true;

    if (!mounted) return;
    var downloading = false;
    var received = 0;
    var total = 0;

    showDialog(
      context: context,
      barrierDismissible: !required,
      builder: (dialogContext) => StatefulBuilder(
        builder: (dialogContext, setDialogState) => AlertDialog(
          title: Text(required ? 'UPDATE REQUIRED' : 'FS VPN UPDATE AVAILABLE'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('FS VPN $version  (Build $build)',
                    style: const TextStyle(fontWeight: FontWeight.bold)),
                const SizedBox(height: 12),
                Text(notes.isEmpty ? 'A new version is ready.' : notes),
                const SizedBox(height: 12),
                const Text(
                  'The update will download inside FS VPN. Android will then '
                  'ask you to approve installation.',
                ),
                if (downloading) ...[
                  const SizedBox(height: 16),
                  LinearProgressIndicator(
                    value: total > 0
                        ? (received / total).clamp(0.0, 1.0).toDouble()
                        : null,
                  ),
                  const SizedBox(height: 8),
                  Text(
                    total > 0
                        ? 'Downloading ${(received / 1048576).toStringAsFixed(1)} / ${(total / 1048576).toStringAsFixed(1)} MB'
                        : 'Downloading ${(received / 1048576).toStringAsFixed(1)} MB',
                  ),
                ],
              ],
            ),
          ),
          actions: [
            if (!required)
              TextButton(
                onPressed: downloading ? null : () => Navigator.pop(dialogContext),
                child: const Text('LATER'),
              ),
            FilledButton(
              onPressed: apkUrl.isEmpty || downloading
                  ? null
                  : () async {
                      setDialogState(() => downloading = true);
                      try {
                        await _vpn.openUpdateUrl(
                          apkUrl,
                          expectedSha256: update['sha256']?.toString() ?? '',
                          onProgress: (done, length) {
                            if (!dialogContext.mounted) return;
                            setDialogState(() {
                              received = done;
                              total = length;
                            });
                          },
                        );
                        if (dialogContext.mounted) {
                          Navigator.pop(dialogContext);
                        }
                      } catch (error) {
                        if (dialogContext.mounted) {
                          setDialogState(() => downloading = false);
                        }
                        if (!mounted) return;
                        ScaffoldMessenger.of(context).showSnackBar(
                          SnackBar(content: Text('Update failed: $error')),
                        );
                      }
                    },
              child: Text(downloading ? 'DOWNLOADING...' : 'DOWNLOAD & INSTALL'),
            ),
          ],
        ),
      ),
    );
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
      body: SafeArea(
        child: IndexedStack(
          index: _index,
          children: pages,
        ),
      ),
      bottomNavigationBar: NavigationBar(
        backgroundColor: Colors.white,
        selectedIndex: _index,
        onDestinationSelected: (index) {
          setState(() => _index = index);
        },
        indicatorColor: AppColors.brandBlue.withOpacity(0.15),
        destinations: const [
          NavigationDestination(
            icon: Icon(Icons.home_outlined),
            selectedIcon: Icon(
              Icons.home,
              color: AppColors.brandBlue,
            ),
            label: 'Home',
          ),
          NavigationDestination(
            icon: Icon(Icons.bar_chart_outlined),
            selectedIcon: Icon(
              Icons.bar_chart,
              color: AppColors.brandBlue,
            ),
            label: 'Usage',
          ),
          NavigationDestination(
            icon: Icon(Icons.article_outlined),
            selectedIcon: Icon(
              Icons.article,
              color: AppColors.brandBlue,
            ),
            label: 'Logs',
          ),
          NavigationDestination(
            icon: Icon(Icons.tune_outlined),
            selectedIcon: Icon(
              Icons.tune,
              color: AppColors.brandBlue,
            ),
            label: 'Settings',
          ),
        ],
      ),
    );
  }
}

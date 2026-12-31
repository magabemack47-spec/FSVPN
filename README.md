# FSVPN
Four Seven Multi Protocol vPN 

## Publishing an Android release

1. Update `version` in `pubspec.yaml` using `MAJOR.MINOR.PATCH+BUILD`. The version must be newer than the build currently published in `update.json`.
2. Push the change to `main` and wait for the Android validation workflow to pass.
3. In **Actions → Build FS VPN signed release → Run workflow**, select `main` and enter the matching `vMAJOR.MINOR.PATCH` tag (for example `v1.0.13`).
4. The workflow signs and verifies the APKs, publishes the GitHub release, and updates both update manifests with the universal APK URL and SHA-256 checksum. The panel serves one manifest as an in-app update-check fallback.

The release workflow fails before publishing if the tag does not match `pubspec.yaml`, the build number is not newer, or signing secrets are unavailable.

## License and source

FS VPN is distributed under the GNU General Public License, version 3 or (at your option) any later version (GPL-3.0-or-later). See [LICENSE](LICENSE) for the full license text and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for the VPN engine attribution. Each published APK must be accompanied by its exact corresponding source and complete third-party license notices.

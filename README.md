# FSVPN
Four Seven Multi Protocol vPN 

## Publishing an Android release

1. Update `version` in `pubspec.yaml` using `MAJOR.MINOR.PATCH+BUILD`. The version must be newer than the build currently published in `update.json`.
2. Push the change to `main` and wait for the Android validation workflow to pass.
3. In **Actions → Build FS VPN signed release → Run workflow**, select `main` and enter the matching `vMAJOR.MINOR.PATCH` tag (for example `v1.0.8`).
4. The workflow signs and verifies the APKs, publishes the GitHub release, and updates `update.json` with the universal APK URL and SHA-256 checksum.

The release workflow fails before publishing if the tag does not match `pubspec.yaml`, the build number is not newer, or signing secrets are unavailable.

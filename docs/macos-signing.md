# Signing Beacon for Apple Silicon

The manual workflow prepares the Mac pair only. It has read-only repository access.
The existing release branch checks still produce the normal Windows EXE and ZIP,
and Mac test builds. Keep those ad hoc Mac builds out of the signed release.

## Before dispatch

Protect main and review every workflow that can target the environment. In this
repository create the dedicated environment `macos-signing-pilot` with a deployment
branch rule for main only, no tags, ReeceRRG12 as required reviewer and administrator
bypass disabled. Allow self-review for a solo dispatch. Stop if any protection is
missing. Store only environment secrets, using private owner-controlled input.

- `MACOS_CERTIFICATE_P12_BASE64` and `MACOS_CERTIFICATE_PASSWORD` for Developer ID Application
- `APPLE_ID`, `APPLE_TEAM_ID` and `APPLE_APP_SPECIFIC_PASSWORD` for Apple notarization
- `PILOT_ARCHIVE_PASSWORD` for the encrypted download, a separate random password of at least 24 ASCII characters

After separate approval, select **Protected Beacon macOS signing** on main and
enter the full reviewed head SHA. Before approving the pending job check the
workflow, actor, main head, run SHA, first attempt and successful candidate tests.
Decline stale runs and reruns. The ad hoc candidate and artifact metadata are
public. Only the signed download is encrypted. Both artifacts expire after one day.

## What to verify

The signer uses hardened runtime without JIT or library validation exceptions.
The radio helper retains its location descriptions. Signing iPerf3 changes its
digest, so Beacon seals the new hash in Info.plist before signing the outer app.
The app is notarized and stapled first. The final updater ZIP contains that app
and is submitted separately because ZIP containers cannot be stapled. The signed
DMG receives its own ticket. The signer checks both delivered copies, licence files,
Gatekeeper, timestamps and tickets. A hidden demo launch follows keychain cleanup.

Compare the encrypted image SHA-256 with the signing log before opening it.
Check the receipt commit and three Apple submission IDs, then verify SHA256SUMS.txt.
Use a fresh Mac staging directory containing only the two signed files and their
manifest. Run `.github/verify_packages.py` with those files in a clean dist directory
on both macOS versions. Check the updater from the previous version against the
final ZIP and its digest. Review launch from a quarantined download before release.

For 0.9.4 the two Mac assets are `PiNT-Beacon-0.9.4-macOS-arm64.dmg` and
`PiNT-Beacon-0.9.4-macOS-arm64.zip`. Combine them with the Windows AMD64 EXE and
ZIP from the same commit, Cygwin source, LICENSE, THIRD_PARTY_NOTICES.txt and a
regenerated combined SHA256SUMS.txt. Keep receipt.json and the encrypted image
out of the release. Tagging, publication and website changes need separate review.

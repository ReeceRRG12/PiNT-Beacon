# Beacon on Apple Silicon

**Target macOS Monterey 12.3 or later.** Direct PDF floor plan import needs macOS 13.
This is a build target pending checks on older Macs. The 0.8.7 downloads require macOS 26.
There is no Intel build.

## Why 12.3

The window uses the Mac’s own WebKit. Monterey 12.3 ships [WebKit 15.4](https://webkit.org/blog/12445/new-webkit-features-in-safari-15-4/),
which supplies modal dialogues, `:has()`, `at()`, `findLast()` and `Object.hasOwn()`.
Beacon uses these across the survey, Lab, AV, Spectrum and save controls. Earlier
Monterey installations lack parts of that set as shipped. pywebview’s Cocoa navigation
handler uses [shouldPerformDownload](https://developer.apple.com/documentation/webkit/wknavigationaction/shouldperformdownload),
available from 11.3.

A regular expression in the Flow importer previously needed [WebKit 16.4](https://webkit.org/blog/13966/webkit-features-in-safari-16-4/).
The whole page could fail to parse before the first screen appeared. Matching the
preceding boundary explicitly keeps the same attempt codes. Where [WebKit 17 popovers](https://webkit.org/blog/14445/webkit-features-in-safari-17-0/)
are absent, status messages use the page or the open dialogue. Newer systems retain
native popovers.

## Native components

The [0.1.0 packager](https://github.com/ReeceRRG12/PiNT-Beacon/blob/679f1499597eb2c7a1f3edb6295ade69b158c4c5/package.py#L100-L106) originally took the highest binary minimum.
In a retained, signed 0.1.0 build, 57 files required 26.0, including Python
and its extensions. The iPerf3 build acquired an explicit 26.0 target in
[0.5.0](https://github.com/ReeceRRG12/PiNT-Beacon/commit/c81c6e57d753c04eeba1c744aed9910d3f02f9f8).
By 0.8.7, the Python framework and extensions targeted 11.0. Only iPerf3
still required 26.0.

The minimum in a Mach-O load command describes that binary. The app’s
`LSMinimumSystemVersion` also accounts for WebKit. The SDK version used to compile
a file is a different number.

| Component | Recorded macOS minimum | Use |
| --- | --- | --- |
| PyInstaller launcher and CPython 3.14.11 framework | 11.0 | Application and interpreter |
| Python extensions, PyObjC 13.1, Cocoa, Foundation, CoreFoundation and WebKit bridges | 11.0 | Desktop, file pickers, native callbacks and standard library |
| Pillow 13 and image codecs, OpenSSL, Zstandard, cryptography, cffi, psutil, rpds and zeroconf native code | 11.0 | Images, compression, TLS, validation and networking |
| PiNT Beacon Radio | 12.0 | Separate signed CoreWLAN and Core Location helper |
| ESnet iPerf3 3.22.2 | 12.3 | Rebuilt from the same pinned source with static libiperf. This was the only 26.0 binary in 0.8.7. |
| PDFium in pypdfium2 5.15.2 | 13.0 | Optional, loaded only to import new PDF pages during normal use |

The build checks the architecture and minimum of every Mach-O file by content,
including files without an extension. Only `Frameworks/pypdfium2_raw/libpdfium.dylib`
may exceed 12.3, and no other binary may link to it. The verifier prints each
path and minimum from the extracted ZIP, mounted DMG and copied app and compares all three lists.
On Monterey the import dialogue explains how to export a page in Preview. The
picker offers PNG and JPEG and the backend rejects a PDF before importing PDFium.
Previously rendered pages are stored as images, so reopening a survey has no
PDFium dependency. Build the full package on a system that can install the
macOS 13 arm64 PDFium wheel.

## Permissions and field behaviour

- **Wi-Fi.** Apple’s [hidden-inclusive CoreWLAN scan](https://developer.apple.com/documentation/corewlan/cwinterface/scanfornetworks%28withssid%3Aincludehidden%3A%29)
  dates to 10.13. The SDK’s `CWInterface.h` and `CWNetwork.h` document restrictions on
  BSSIDs and other identifying fields. [Apple confirmed the SSID change in Sonoma](https://developer.apple.com/forums/thread/732431).
  Beacon requires authorisation before scanning on every supported version. The
  helper uses the [foreground request](https://developer.apple.com/documentation/corelocation/cllocationmanager/requestwheninuseauthorization%28%29)
  from 10.15 and [authorisation status](https://developer.apple.com/documentation/corelocation/cllocationmanager/authorizationstatus-swift.property)
  and [delegate callback](https://developer.apple.com/documentation/corelocation/cllocationmanagerdelegate/locationmanagerdidchangeauthorization%28_%3A%29)
  from 11. It guards [AppKit activation](https://developer.apple.com/documentation/appkit/nsapplication/activate%28%29)
  at 14 and uses the earlier activation method below 14. It requests no coordinates.
- **Location Services.** Allow PiNT Beacon Radio under System Preferences → Security & Privacy → Privacy
  on Monterey or System Settings → Privacy & Security from 13. See [Apple’s settings guide](https://support.apple.com/guide/personal-safety/manage-location-services-settings-ips9bf20ad2f/1.0/web/1.0).
  The radio and region determine [6 GHz availability](https://support.apple.com/en-ca/102285).
  Missing identifiers, channel details or optional `system_profiler` readings remain unknown.
- **Network tools.** Managed Flow 0.6.7, discovery, AV, OpenSpeedTest and iPerf3 use
  sockets, the native client and the existing interface and route checks. From macOS 15,
  [Local Network privacy](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy)
  is separate from Location Services. Keep the Bonjour service declaration and network
  purpose string. Test grants from Finder because command-line launches and ad hoc
  signatures can affect permission tracking.
- **USB, storage and updates.** Spectrum uses pySerial and a Foundation process activity
  assertion during recording. [USB accessory approval](https://support.apple.com/guide/deployment/depf8a4cb051/web)
  can apply on Apple Silicon laptops from 13. Survey saves use advisory file locking,
  access lists and atomic replacement. Exports and offline training use local files.
  Downloads use TLS and macOS quarantine attributes. These paths retain their existing
  behaviour and still need device and shared-folder checks.

## Radio helper startup

Open the DMG, copy **PiNT Beacon** to **Applications**, eject the image and
open the copy. If the helper reports a missing reply, include the launch
status when reporting the problem. A launch failure alone says nothing
about your Location Services grant.

Beacon starts its signed helper through Launch Services. The old version
check could finish before `open -W` began waiting for it. From 0.9.1 the
helper completes AppKit startup for every command. The version check
still returns before any location or Wi-Fi access.

Beacon accepts a complete reply even if the launcher reports a wait error.
It allows up to half a second for an empty or incomplete reply to finish
within the original timeout. Only a failed launch or lost wait with no
reply can trigger one fresh version check. A scan, connection reading or
access request runs at most once per call. Diagnostics omit raw launcher
output and local paths.

If the launcher times out, Beacon reads the private reply file once before
cleanup. It uses a complete reply already on disk. Missing or partial data
still produces a timeout. Closing Beacon prevents queued radio requests from
starting. A request already running in macOS may take time to finish.

While **Request access** is pending, you can dismiss Beacon's dialogue.
The macOS permission prompt may still need a response. A late answer cannot
start a scan from a dismissed dialogue. Wait for the request to finish
before starting a walk or a stationary capture.

## Verification

The [package workflow](../.github/workflows/beacon-packages.yml) runs on a push to a
`release/beacon-*` branch. It builds on `macos-26` and `windows-2025`. After both pass,
`macos-15` uses the **same macOS 26 ZIP, DMG and checksums** for that commit.
It checks out the same source, reports the OS and architecture, installs the pinned
dependencies with CPython 3.14.11 and Node 24, and runs these stages with
`PINT_FLOW_OFFLINE=1`.

1. `python .github/offline.py` checks Python, OpenSSL and the Flow wheel, then runs the Python and page suites.
2. Download the Mac artifact for this commit and run `python .github/verify_packages.py`.
   Check both hashes, signatures, metadata, notices, UI files and all native minima.
   Test the extracted ZIP and the read-only DMG. Copy the app and notices from the
   DMG to a temporary Applications folder, eject the image and repeat on the copy.
   The verifier retries a busy ejection twice without forcing it. For each copy,
   compare its preview with source, check the iPerf3 version and run the hidden
   demo. The packaged Mac app locates its own radio helper and asks for its
   version through Launch Services before checking the chart and table.
3. `python .github/verify_packages.py --walkthroughs` runs the offline desktop fixtures
   and repeats the survey with popovers disabled and Monterey’s PDF restriction.
4. `python .github/verify_packages.py --spectrum-and-previews` checks Spectrum and
   the standalone Flow and Attenuation examples.

[GitHub’s standard Apple Silicon runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)
do not reach Monterey. A simulated restriction on recent WebKit cannot establish
compatibility with the real earlier engine.

Before claiming field support, use the same packages on a physical 12.3 Mac with
its original WebKit and on Ventura 13. Check both demo launches, messages over
dialogues, native pickers, saved and reopened plans, image imports, PDF refusal
on 12 and a multi-page PDF on 13. Check denied and allowed Location Services,
relaunch, SSID/BSSID, channel, scan and connection readings on authorised hardware.
Repeat on Sonoma for the SSID change and on current macOS for parity. Record OS,
WebKit and hardware versions. Test USB, local-network consent and live traffic
separately with permission. Offline checks do not exercise those paths.

# PiNT Beacon validation

## 0.9.4 (unreleased)

On 1 January 2027, 350 Python tests, 31 page suites and the offline source demo
passed on Apple Silicon with macOS 27.3. Local packaging stopped because the local
Python runtime requires macOS 26. The 12.3 compatibility check remains in place.

A separate rehearsal used a copy of the 0.9.3 package. Ad hoc nested signing,
iPerf3 digest renewal, ZIP and mounted DMG comparisons and encryption passed.
Apple submissions, tickets and identity checks were simulated. Library validation
blocked the hardened ad hoc launch without a matching signing team. A hosted
0.9.4 build, real Developer ID launch, notarization and release checks remain open.

## 0.9.3

The [0.9.3 release notes](https://github.com/ReeceRRG12/PiNT-Beacon/releases/tag/v0.9.3) link to the hosted package checks for the distributed files. The local checks below used the same application sources. None of them used a real network share, radio or live traffic.

| Platform and device | Protocol or task | Test date (UTC) | Scope and evidence | Status |
| --- | --- | --- | --- | --- |
| Apple Silicon Mac, macOS 27.3 | Survey, Walk, Lab, Profiler, Spectrum, Flow and AV | 2026-12-30 | All 347 Python tests, with network calls refused, and all 31 JavaScript suites. New tests cover [AV evidence](../tests/test_av_receiver.py), [Flow recovery](../tests/test_flow_control.py) and [unknown AP changes](../tests/walk_report.cjs). | synthetic/offline |
| Apple Silicon Mac, simulated SMB errors | Save and Save As to a network share | 2026-12-30 | [Save tests](../tests/test_stale_save.py) copied the errors macOS gives when a share refuses a folder lock. A real share has not been tried. | synthetic/offline |
| Mac WebKit, fixture radios | Survey, Lab, Profiler, Spectrum, Flow, iPerf3 and AV windows | 2026-12-30 | Thirteen desktop walkthroughs, including [normal and simulated Monterey](../tests/desktop_smoke.py), and a launch check. The [Profiler walkthrough](../tests/attenuation_smoke.py) failed three times before it passed, because macOS slows hidden test windows. | synthetic/offline |
| Apple Silicon Mac and physical Windows 11 x64 laptop | Wi-Fi adapter, permissions, field walks, AP changes, shared folders and export review in spreadsheet apps | No test | [Field checklist](walking-survey.md#physical-checks-still-needed). Record each device and task separately. | expected/untested |
| Apple Silicon Mac, macOS 12.3 and 13 | Launch and plan import | No test | [Platform targets](macos.md). A simulated restriction cannot verify an older OS. | expected/untested |
| Mac and Windows PC | Physical ESP32-C5 receiver, RF comparisons, live Flow, iPerf3 and AV | No test | No new hardware or traffic results. | expected/untested |
| Intel Mac or macOS 12 | Intel build and direct PDF import on Monterey | No test | [Mac limits](macos.md). Use PNG or JPEG on Monterey. | unsupported |

## 0.9.2

The [0.9.2 release notes](https://github.com/ReeceRRG12/PiNT-Beacon/releases/tag/v0.9.2) link to the hosted package checks for the distributed files. The local checks below used the same application sources. They provide no physical Wi-Fi confirmation.

| Platform and device | Protocol or task | Test date (UTC) | Scope and evidence | Status |
| --- | --- | --- | --- | --- |
| Apple Silicon Mac, macOS 27.3 | Survey, Lab, Profiler, Spectrum, Flow and AV reporting | 2026-12-30 | 38 selected Python tests and 12 JavaScript suites including [report context](../tests/report_context.cjs) and [Walk CSV](../tests/walk_report.cjs). | synthetic/offline |
| Mac WebKit, fixture radios | Survey, Lab and Profiler exports | 2026-12-30 | Four desktop walkthroughs included [normal and simulated Monterey](../tests/desktop_smoke.py) and redacted files. | synthetic/offline |
| Apple Silicon Mac, local build | App, ZIP, read-only DMG and copy after eject | 2026-12-30 | [Package checks](../.github/verify_packages.py) covered signatures, previews, offline demos and the helper version. | synthetic/offline |
| Apple Silicon Mac and physical Windows 11 x64 laptop | Wi-Fi adapter, permissions, field walks, AP changes, shared folders and export review in spreadsheet apps | No test | [Field checklist](walking-survey.md#physical-checks-still-needed). Record each device and task separately. | expected/untested |
| Apple Silicon Mac, macOS 12.3 and 13 | Launch and plan import | No test | [Platform targets](macos.md). A simulated restriction cannot verify an older OS. | expected/untested |
| Mac and Windows PC | Physical ESP32-C5 receiver, RF comparisons, live Flow, iPerf3 and AV | No test | No new hardware or traffic results. | expected/untested |
| Intel Mac or macOS 12 | Intel build and direct PDF import on Monterey | No test | [Mac limits](macos.md). Use PNG or JPEG on Monterey. | unsupported |

## 0.9.1

[Release 0.9.1](https://github.com/ReeceRRG12/PiNT-Beacon/releases/tag/v0.9.1) was published on 30 December 2026 from [2bfebaa](https://github.com/ReeceRRG12/PiNT-Beacon/commit/2bfebaa743c3e8fa62d5b2b73c8e95910840bbbd). The following table applies only to that build. Dates are UTC.

The **physical user-confirmed** status requires a dated result tied to the actual build, device and task. No 0.9.1 field result has been confirmed yet. Earlier Mac Wi-Fi use and [single-board USB trials](spectrum-hardware.md) remain historical evidence. A Windows VM does not validate a physical Windows laptop.

| Platform and device | Protocol or task | Test date | Scope and evidence | Status |
| --- | --- | --- | --- | --- |
| macOS 26.7.3, arm64 runner | DMG, ZIP, radio helper | 2026-12-29 | [Build and checks][mac26] covered signatures, offline demos and the helper version from the image, extracted app and copy after eject. | hosted package test |
| macOS 15.8.3, arm64 runner | Same DMG and ZIP | 2026-12-29 | [Reused the macOS 26 packages][mac15] for the offline checks. | hosted package test |
| Windows Server 2025, x64 runner | EXE, extracted ZIP, WebView2 | 2026-12-29 | [Built and ran the packages][win] with demo data. | hosted package test |
| macOS and Windows runners, mock radios | CoreWLAN and WLAN API, 802.11 elements, WPS | 2026-12-29 | [Offline suites][run] checked helper replies, AP names, conflicts and missing fields with fixtures. | synthetic/offline |
| macOS and Windows runners, simulated surveys | Walks, pins, save and export | 2026-12-29 | [Offline suites][run] covered pause during save, delayed permission replies, BSSID changes and reports. | synthetic/offline |
| macOS and Windows runners, test data | Spectrum, Profiler, Flow, iPerf3 and AV | 2026-12-29 | [Offline suites][run] exercised decoding, calculations and example results without field measurements. | synthetic/offline |
| Apple Silicon Mac and physical Windows 11 x64 laptop | Wi-Fi adapter, real permission prompts, AP identity and walking survey | No test | [Field checklist](walking-survey.md#physical-checks-still-needed) and [AP evidence](ap-identity.md). Record each OS and adapter separately. | expected/untested |
| Apple Silicon Mac, macOS 12.3 and 13 | Launch and plan import | No test | [Mac targets](macos.md). Check image import on 12.3 and direct PDF import on 13. | expected/untested |
| Mac and Windows PC, XIAO ESP32-C5 | Native USB, ESP-SDR protocol 6 | No test | [Receiver checklist](spectrum-hardware.md). No current physical capture or replay confirmation. | expected/untested |
| Mac and Windows PC, Wi-Fi adapter and reference AP | Attenuation Profiler | No test | [Field procedure](attenuation.md). Check repeat readings and spread on the same radio. | expected/untested |
| Mac and Windows PC, authorised endpoints | Live Flow, iPerf3 and AV traffic | No test | [Release limits][limits]. Each protocol and direction needs its own result. | expected/untested |
| Mac and Windows PC, shared storage | Save, pause and reopen | No test | [Release limits][limits]. Local save tests cannot establish behaviour across machines. | expected/untested |
| Intel Mac | Native Beacon package | No test | [No Intel build](macos.md). | unsupported |
| Apple Silicon Mac, macOS 12 | Direct PDF floor plan import | No test | [Requires macOS 13](macos.md). Use PNG or JPEG on Monterey. | unsupported |

Each [hosted job][run] reported 332 Python tests and 30 page suites. Windows reported 11 Python skips. The [release notes][limits] also record 42 local helper version replies, including one macOS wait warning. The original empty reply was not reproduced. A version reply does not establish permission or scan success.

## Sharing an existing field result

Use one entry per version, platform and task. Failures and partial results are useful too.

- Describe the **setup** with the Beacon version and package, OS build, device or adapter model and driver or firmware if known.
- Include the **test date and time zone**, protocol or task and what you expected.
- Give **evidence** of what happened, how often and how you checked it. Distinguish a physical device from a VM or demo.

For a walk, distinguish taps from estimated positions and observed BSSID changes from operator-marked dropouts. For AP identity, say which fields were advertised, missing or conflicting. An address prefix alone cannot confirm the make or model.

Share a sanitised summary through [Contributing](../README.md#contributing). Omit credentials, client and network identifiers, locations, plans and raw files. Keep suspected vulnerabilities out of public issues.

[run]: https://github.com/ReeceRRG12/PiNT-Beacon/actions/runs/52542853736
[mac26]: https://github.com/ReeceRRG12/PiNT-Beacon/actions/runs/52542853736/job/162564846130
[mac15]: https://github.com/ReeceRRG12/PiNT-Beacon/actions/runs/52542853736/job/162574895555
[win]: https://github.com/ReeceRRG12/PiNT-Beacon/actions/runs/52542853736/job/162564846674
[limits]: https://github.com/ReeceRRG12/PiNT-Beacon/releases/tag/v0.9.1

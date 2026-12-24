# Engineering notes for 0.1

## Why Python

In this build the laptop asks its operating system for a connection sample about once a second during a capture. Native radio calls and driver behaviour determine the useful sampling cadence. There is no measured CPU bottleneck to justify a language migration. Python keeps the survey model, Excel generation, PDF rendering and packaging accessible to the existing PiNT toolchain.

| Option | Trade-off for Beacon |
| --- | --- |
| Python and a native web view | [pywebview](https://pywebview.flowrl.com/guide/interdomain.html) supplies a local JS bridge. An inline SVG map and HTML table share one filter. The [host engines](https://pywebview.flowrl.com/guide/installation.html) are WebKit and WebView2. Desktop builds include the Python runtime. |
| Rust and Tauri | A credible option for a sustained high-rate workload, or if measured distribution constraints justify it. The [build prerequisites](https://v2.tauri.app/start/prerequisites/) add a Rust toolchain and platform build tooling. The same OS permissions and radio limits remain. |

The native interfaces are separated from the survey document and UI. [PyInstaller](https://pyinstaller.org/en/stable/) builds on each target OS. If profiling later identifies a CPU-intensive decoder, that component can be replaced independently. The original Pi-hosted server design is outside 0.1.

## Survey method

The [published 2022 ECSE Troubleshooting agenda](https://www.netpeppers.com/fileadmin/images/campus/ECSE_Troubleshooting/EKH_ECSE-Troubleshooting-Agenda.pdf) covers client and device differences, assessment surveys, secondary coverage, signal-to-noise ratio, channel assessment, roaming, beacon interpretation and spectrum analysis. The [issuer’s current badge description](https://www.credly.com/org/ekahau/badge/ecse-troubleshooting) emphasises measuring and analysing anomalies. These public sources inform the workflow. Beacon is independent and makes no certification claim.

1. **Establish requirements.** Select targets for the least capable relevant client. An engineer’s laptop may have a different antenna and receive sensitivity from the affected device. The example −67 dBm primary and secondary target follows [Ekahau’s secondary coverage example](https://www.youtube.com/watch?v=5ooqHQpIdfo). The 25 dB SNR example is within the range discussed in [Wi-Fi Network Design For Dummies, Ekahau Special Edition](https://airwire.dk/wp-content/uploads/2021/07/Wi-Fi_for_dummies.pdf#page=21). These are project defaults, not universal limits.
2. **Collect comparable observations.** Use the same device, orientation and position. Keep association sampling, scans and throughput tests separate. Compare a good location against the problem spot and repeat after a controlled change. Scan-to-scan RSSI differences are observations, not proof of causation.
3. **Hand over the evidence.** The HTML summary gives a reviewer the symptom, context and findings. The original document retains raw data. For airtime, actual roam timing, retries, packet analysis or energy from non-Wi-Fi sources, use appropriate additional instrumentation.

### Reading the radio fields

- On macOS, the signed helper uses [CoreWLAN](https://developer.apple.com/documentation/corewlan/cwinterface/scanfornetworks%28withssid%3Aincludehidden%3A%29). Access to network identities requires Location Services. During timed captures with permission, the helper layer also asks `system_profiler` for current network fields. macOS may query nearby networks during this operation. Only current-network scalar fields are retained. Asynchronous MCS and spatial-stream readings are best effort. Current Rx PHY may be absent.
- On Windows, Beacon uses the [Native Wi-Fi scan API](https://learn.microsoft.com/en-us/windows/win32/api/wlanapi/nf-wlanapi-wlanscan), BSS results and IP Helper, selecting the first connected WLAN interface when possible. [Windows privacy controls](https://learn.microsoft.com/en-us/windows/win32/nativewifi/wi-fi-access-location-changes) can deny these queries. Beacon waits up to ten seconds for a scan to finish. It marks an entry older when Windows received it before the scan started. Reported multi-link data stays separate. Where possible a single current link supplies width, with cached advertised width labelled separately. This backend does not infer MCS, streams, noise or SNR. Signal-quality percentages never become dBm.
- Channel span comes from operation elements or OS channel information. A unique 40/80 MHz centre can follow the [standard channel groupings](https://www.mathworks.com/help/wlan/ug/valid-channel-number-and-bandwidth-combinations.html). Country and hardware affect which channels a laptop can see. The map is descriptive and makes no regulatory recommendation.
- The Excel calculator uses full-channel OFDM reference rates. See [iBwave’s Wi-Fi 6 reference](https://www.ibwave.com/storage/app/media/pdf/posters/iBwave-Wireless-Standards-Wi-Fi-6-Poster-1.pdf) and [802.11ac: A Survival Guide, Table 2-5](https://euro.ecom.cmu.edu/resources/elibrary/auto/802dot11ac_A_Survival_Guide.pdf#page=51). Actual negotiated rates depend on guard interval, width, MCS, streams and other factors.

## Field verification

Use an authorised lab before relying on 0.1 in production.

- Test with location access denied and granted, then with Wi-Fi off and disconnected. Check error, unavailable and disconnected states against the OS.
- At a known AP, compare BSSID, primary channel, width, centre and RSSI against a controller and a second client. Include a bonded channel and 6 GHz where hardware permits. Record adapter, OS and driver versions.
- Capture at a marked position, walk between APs, repeat, save and reopen the file on the other platform. Compare the timestamps and association history. Keep a copy before editing.
- Run a local test against a wired OpenSpeedTest endpoint. Check route, repeatability, cancellation, before/after link context and the exported test history. Verify the workbook in the recipient’s spreadsheet software.
- Verify the optional updater with controlled release assets before public distribution. [GitHub release assets](https://docs.github.com/en/rest/releases/assets) supply the expected digest and size. Name packages `PiNT-Beacon-0.1.1-macOS-arm64.zip` or `PiNT-Beacon-0.1.1-Windows-AMD64.zip`, matching the version in the stable release tag.

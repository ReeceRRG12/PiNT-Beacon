# PiNT Beacon 0.9.4 (unreleased)

PiNT Beacon is an open-source Wi-Fi survey and troubleshooting tool for **macOS and Windows 11**. Record your laptop’s connection as you walk a floor plan, take stationary samples, map nearby beacons and hand the evidence to another engineer.

**[Release v0.9.3 · Network share saves and report fixes](https://github.com/ReeceRRG12/PiNT-Beacon/releases/tag/v0.9.3)** · [Mac DMG](https://github.com/ReeceRRG12/PiNT-Beacon/releases/download/v0.9.3/PiNT-Beacon-0.9.3-macOS-arm64.dmg) · [Windows EXE](https://github.com/ReeceRRG12/PiNT-Beacon/releases/download/v0.9.3/PiNT-Beacon-0.9.3-Windows-AMD64.exe) · [Windows ZIP](https://github.com/ReeceRRG12/PiNT-Beacon/releases/download/v0.9.3/PiNT-Beacon-0.9.3-Windows-AMD64.zip)

[Walk a floor plan](docs/walking-survey.md) · [Check a video path](docs/av.md) · [Measure signal loss](docs/attenuation.md) · [Connect to a PiNT Flow server](docs/flow.md) · [Try the four-station walkthrough](docs/flow.md#five-minutes-offline) · [Start Spectrum Training](docs/spectrum.md#launch-training)

![Frequency map of the simulated Meridian House survey](docs/frequency-map.png)

### Changes in 0.9.4 (unreleased)

- Added a [reviewed macOS signing workflow](docs/macos-signing.md) for the Apple Silicon DMG and updater ZIP. The download links above still point to 0.9.3.

### Changes in 0.9.3

- **Network shares** · Saving a survey from a Mac to an SMB share no longer fails with "Is a directory", a fault since 0.8.7. macOS can't lock a folder on a share, so Beacon now saves there without the lock. It still checks first that no other program has changed the file.
- **First save** · A change made while the first Save window is open, such as a scan finishing, is now saved straight after it.
- **AP changes** · The count stays blank if the AP is different after a reading with no reliable BSSID. It used to show 0. This applies to the survey, handover, CSV and Excel reports, and one unknown pin leaves the Excel room total blank. The walk timeline, summary and handover [say when the AP changed during a break](docs/walking-survey.md#save-and-share).
- **AP names** · A long Cisco name no longer conflicts with the shortened copy that the same AP advertises in its older 16-byte field.
- **AV worst interval** · A second with no packets now counts as the worst, with no loss or jitter figure. Before, a second that did receive packets could take its place.
- **AV exports** · You can now export an inconclusive test whose last interval arrived late, and a network name that reads like a password no longer blocks an export. Beacon asks for a different location name before the test if yours reads like a password or token.
- **Managed Flow** · **Recover this group** now works for a client that was slow to stop after you cancel. The guidance covers both ways to recover a result.
- **Clearer messages** · Network tests say when they are waiting for a scan or a Wi-Fi access request, including AV **Review** and **Start**, which used to do nothing. Lab **Start**, iPerf3 **Review** and Profiler **Save** explain when autosave is paused. Granting Wi-Fi access with **Walk** selected clears the old permission message.
- **Walk handover** · Events with no position say "Unplaced" once, not twice.
- **Closing Beacon** signals every other running test before it waits for the AV test to stop.
- [Build and verify](#build-and-verify) lists every check again.

### Changes in 0.9.2

- **Report times** now distinguish generation time from observations. Local survey times include the zone. CSV, Excel and handover reports convert explicit offsets to UTC and preserve unverified text. Raw survey evidence stays unchanged.
- **Report versions** identify the exporter. Suggested report filenames include the Beacon version and platform. Keep that information with CSV and JSON files when renaming them. The saved survey does not record the capture build.
- **Rates and walks** distinguish transmit PHY rates from measured throughput and show how many reliable AP comparisons were possible. [Walk CSV guidance](docs/walking-survey.md#save-and-share) explains blank changes and position units.
- **Sharing** guidance now explains what Lab, Spectrum, Profiler and AV redaction keeps. CSV headers, workbook layout and saved file formats are unchanged.

### Changes in 0.9.1

- **PiNT Beacon Radio** now finishes Mac app startup before answering the quick version check. Beacon gives a late reply up to half a second to finish within the existing timeout. Only a failed version check with no reply can retry once. Scans, connection readings and permission prompts are never repeated by the launcher.
- A missing reply now shows the launch status and how to reopen Beacon from Applications. [Mac package checks](docs/macos.md#verification) exercise the bundled helper directly from the read-only DMG, the extracted ZIP and the copy after ejection. The verifier gives macOS time to release a busy image.
- If the Mac launcher times out, Beacon checks once for a complete reply already on disk. Queued radio work stops when Beacon closes.
- **Request access** accepts one click while waiting. Dismissing the dialogue or changing surveys prevents a late reply from starting a scan. Timed surveys wait for the request to finish before you can start them.
- Pausing a walk during a slow save now saves the latest marks and pause once the write finishes. Finish and Save As keep the final snapshot without duplicating the save.
- Walks, stationary samples and reports count AP changes only between consecutive, reliable connected readings. **Compare scans** flags cached and ambiguous records instead of giving them a potentially misleading AP name.

### Changes in 0.9.0

- **Frequency map** shows [access point details](docs/ap-identity.md) alongside SSID and BSSID. Search for an advertised AP or device name, make, model, model number or registered address owner. Select a row to see the source of each field, unknowns and conflicting values.
- Survey connections, pins and walk readings can show details from a matching earlier scan. The scan comparison and attenuation radio picker also show AP details. No extra scan, association or network lookup is required.
- Reopen existing surveys to decode their saved scan data. CSV and Excel beacon rows add separate identity and source columns. The printable handover continues to omit these identifiers.
- The offline example includes named and unnamed radios. Try searching for **Loft-01** or **Summit S6**. Real adapter and AP checks are still pending.
- Mac package checks verify the mounted DMG and launch a copy after ejection. The radio helper can fail to start directly from the disk image. Open Beacon from Applications.

### Changes in 0.8.9

- **Survey → Walk** records the associated link from the first tap. Tap at turns, undo a position, mark a dropout, pause and resume with a fresh position. Finish with a tap or keep the remaining readings unplaced. Each walk stays on one floor. Stationary pins keep their own averages.
- Review the route by RSSI or SNR against the survey targets. Inspect times, measurements, estimated positions, gaps, disconnections and AP changes. Correct a tap without changing the observations. Try the [offline L-shaped example](docs/walking-survey.md#try-the-example-offline).
- Walks save in the existing workspace with bounded checkpoints, conflict recovery and the same 96 MiB limit. Interrupted checkpoints reopen for review. Floor plans used by walks stay attached. Demo links are checked before recording. The Frequency map starts directly without a competing Survey refresh.
- **Walk CSV** includes times, tap coordinates and separate estimates for all walks. The HTML handover adds route evidence without embedding the plan or raw radio identifiers. Physical walking checks on both platforms remain open.

### Changes in 0.8.8

- The Apple Silicon build targets **macOS Monterey 12.3** with the same Python runtime. The bundled iPerf3 client now targets 12.3 too. The public 0.8.7 DMG still requires macOS 26.
- On Monterey, import PNG and JPEG floor plans. Direct PDF import needs macOS 13 or later. To use a PDF on Monterey, export the page as an image in Preview first. Plans already saved in surveys still open.
- Older WebKit versions can start the app, show status messages over open dialogues and match Flow attempt codes. Location Services guidance now uses Monterey’s System Preferences path.
- Packaging checks the minimum macOS version of every native binary. The [Mac compatibility notes](docs/macos.md) explain how the same two packages are checked on an older runner and which tests need a real Mac.

### Changes in 0.8.7

- If a survey changes or disappears on disk, Beacon pauses autosave and keeps your draft open. **Save As** keeps a separate copy. **Reopen** asks before discarding your edits.
- Survey saves keep edited pin notes, including a leading blank line, when you use a keyboard shortcut or open a test in Lab. Detailed times include the year and time zone. Search recognises equivalent spellings of accented names.
- Lab checks that the survey can be saved before importing CSV readings. The timeline keeps late readings in long external runs and handles CSV and manual evidence separately for loaded and idle stations.
- Flow flags mixed attempt codes and requires real overlap between receiver intervals. Comparisons use recorded scenario names and identify the contributing runs. Standalone iPerf3 reports include their original settings.
- Managed Flow handles lost Start replies without sending the request again. Failed checkpoints discard provisional readings. You can retry a local history save even after a client disconnects.
- AV rejects scored imports without enough sender evidence and treats partial datagrams as inconclusive even when totals balance. The result identifies the confirmed rate and explains how redaction changes simulation exports.
- Attenuation reports explain observed and distance-adjusted stability separately. Closing Beacon keeps transfers cancelled even if another request reaches the bridge late.
- The release builds run the offline tests and check both packages on each platform. The Windows checks verify the file and product versions against the Beacon version.

### Changes in 0.8.6

- Beacon now uses PiNT Flow 0.6.7 for LAN tests, managed control and AV. A stalled peer can no longer keep a LAN speed test open past its time limit or after **Stop**.
- LAN results and Flow comparisons allow up to three extra seconds for data in transit. The LAN result flags late starts and data arriving more than a second late, and explains how each affects the rate.
- Mac and Windows builds use CPython 3.14.11, including security fixes for update checks and downloads.
- The [Spectrum Training command](docs/spectrum.md#launch-training) uses the correct Windows executable name.

### Changes in 0.8.5

- [AV video path](docs/av.md) now checks the peer’s final byte count, packet count and sender or receiver role against the client’s copy, as Flow 0.6.7 does. Missing or conflicting counters prevent a recommendation.
- Uploads and downloads can tolerate a small, verified shortfall in iPerf3’s sender interval samples. Lab and redacted Beacon reports show the difference in bytes. Receiver throughput, loss and jitter checks are unchanged.

### Changes in 0.8.4

- Lab adds [AV video path](docs/av.md) for Crestron DM-NVX-363 profiles and custom bitrates. Choose a location, interface, peer, direction, headroom and ceiling. Check one profile or step up to a sustained confirmation.
- Review maximum load and duration before authorising any traffic. Beacon runs one paced iPerf3 UDP stream with a supervised Flow AV peer. Stop, feedback limits and path checks protect each trial.
- Inspect sender and receiver measurements, the worst interval, working bitrate, profile fit and changes in the selected Wi-Fi link. Export the original Flow AV result or share a redacted Beacon report.
- Includes nine offline scenarios and a worked Wi-Fi example. The developing peer protocol has only been checked offline.

### Changes in 0.8.3

- The scanner recognises the extended-key variants of SAE and FT-SAE, including mixed WPA2/WPA3 networks, and two more Enterprise authentication types.
- An empty demo opens for review. Choose **Load demo** for a fresh example with simulated scans.
- Save names can include dots, such as `Site 1.2`. Beacon keeps the full name when adding the file extension and refuses to overwrite an existing file under a changed name.
- The desktop app prevents OpenSpeedTest, iPerf3, Flow and active scans from running over one another.
- Lab comparisons, route checks and manual Profiler entry recognise dotted BSSIDs such as `02aa.0000.010b`.
- The Profiler shows **Mixed** when channel widths tie for the most readings. The loss stays in the median if otherwise usable and stability is **Poor** at best.
- Profiler exports distinguish the channel width at radio selection from the widths recorded during each capture. Existing CSV column names are unchanged.

## Install

**Upgrading from v0.1.0 on Mac?** Download the new DMG directly from GitHub. The original Mac updater can find a release, but cannot save its ZIP. Version 0.1.1 fixes the download and handles Macs without Homebrew certificates.

| Platform | Requirements | Getting started |
| --- | --- | --- |
| macOS | Apple Silicon, macOS 12.3 or later (13+ for PDF import). | Open the DMG, drag **PiNT Beacon** into **Applications** and eject the disk image. Launch the app from Applications. |
| Windows | Windows 11 x64 with Microsoft Edge WebView2 | Run the standalone EXE. If you prefer the ZIP, extract the whole folder and open `PiNT Beacon.exe` inside it. |

The published 0.9.3 Mac app is ad hoc signed and has not been notarised. The Windows EXE is unsigned. Your operating system may warn or block launch. Follow your organisation’s software policy. Both platforms also have ZIP packages, SHA-256 checksums and [third-party notices](THIRD_PARTY_NOTICES.txt) on the release page.

See the [Beacon validation matrix](docs/validation.md) for test evidence and outstanding field checks by version.

Early access testing included live Wi-Fi on an Apple Silicon Mac and simulated scans on Windows 11 under x64 emulation. A physical Windows Wi-Fi adapter still needs field testing. [Report a bug or share field results](#contributing).

## Try it

Open **PiNT Beacon** to start a fresh live frequency map. The first scan starts immediately. The map then refreshes every 15 seconds. Choose **Manual** in the toolbar to pause active scans or select a 30 or 60 second interval. Scans can briefly disrupt Wi-Fi traffic.

To explore the app offline, launch it with `--demo` or choose **Load demo** from the folder menu. Demo surveys and reports are marked. You can also build a standalone `dist/Preview.html` from source. This preview uses simulated data, keeps settings for the current session and needs the desktop app for live work and full file support.

## Spectrum and Training

Choose **Spectrum** and press **Play** for a 30-second reference signal. Explore ten guided exercises, try a blind challenge or compare simulated client measurements in WLAN-001. Record and reopen a session to inspect the same trace, peaks and gaps at different speeds.

The default launch starts the live map. [Start with `--training`](docs/spectrum.md#launch-training) to skip scanning and work offline without a receiver. Training and the experimental USB path share the same analyser. [ESP32-C5 support](docs/spectrum-hardware.md) is experimental and has had early testing with one board, on macOS and in a Windows 11 virtual machine. Its recordings last from 20 seconds to about a minute, depending on your settings. The updater checks for stable releases only. Back up your workspaces before upgrading.

## Lab Mode

Choose **Lab** to plan WLAN-001 experiments, time external workloads, import receiver measurements and compare results. Use `python app.py --lab` for a start without a scan or Wi-Fi permission request. **Load simulated example** works without accessories. See the [Lab guide and five-minute check](docs/lab.md) for the pilot, templates, CSV format, comparison method and printable exports.

See the [iPerf3 guide and two-client walkthrough](docs/iperf3.md) for optional wired, TCP and UDP tests. Import JSON on either desktop without an executable. Live tests require a reviewed local route and explicit authorisation. Windows live testing is experimental and requires explicit opt-in. Demo and preview stay offline.

### Check a video path

Choose **Lab → AV video path → Example result** to see how loss at 700 Mbps and a clean 600 Mbps confirmation give a 485 Mbps working budget. This example uses fictional radio readings. See the [AV field guide](docs/av.md) for the peer requirements, trial rules and report options. Beacon runs the client itself. Survey scans never start a load test.

### Measure signal loss

Open **Lab → Attenuation Profiler**. Select one radio, take a reference reading and repeat across the obstruction. Beacon compares the two median RSSI values, retains the sign of the difference and explains what could affect the result. Repeat at named positions or select a separate radio for another band. The [field guide](docs/attenuation.md) covers placement, quality, survey pins, library sharing and the physical validation checklist.

Choose **Simulated examples → Concrete wall → View** for a worked 18 dB example, or **Practise** to try the timed workflow offline. Manual entry works in a field workspace without Wi-Fi access. No Flow installation, controller or additional hardware is needed for profiling.

### Test a PiNT Flow server

On the other computer, start a [PiNT Flow 0.6.7 server](https://github.com/ReeceRRG12/PiNT-Flow/releases/tag/v0.6.7) with **Advertise via mDNS** enabled. In Beacon, open **Lab → Test a PiNT Flow server**. Select your local interface and choose **Find servers**. Pick the matching address to use the advertised port and test mode. For Flow 0.4 or a network without multicast, choose **Enter IP manually**.

Searching leaves the server’s test slot free. Check the destination on a trusted network, confirm authorisation and choose **Start speed test**. Windows also requires experimental live testing opt-in. The test sends uncapped TCP traffic for ten seconds each way and may slow other traffic. Use **Stop** to end it early or select a **Limited test** server for a short, capped diagnostic. See the [Flow guide](docs/flow.md).

Both the macOS and Windows packages include iPerf3 3.22.2. For a stock test, select **Use iPerf3 instead** and enter the server’s LAN IPv4 address and port, usually 5201. On Windows, tick **Enable experimental Windows live test** before **Review test**. Save the workspace when prompted, check the route and authorise **Start**. To change the defaults, choose **Customise**. On Windows, tick **Enable experimental Windows live test** in the custom settings before review. No executable picker is needed unless you choose an override. Running from source requires a separate client on both platforms.

A standard server test needs no pairing. For a simulated four-station comparison, open **Lab → Flow Training**. In a desktop experiment, choose **Flow → Import Flow results** to attach offline `network.run/1` records, including older Beta 4 results. Use a survey pin or **Runs → Test path** for an authorised test. The [Flow field guide](docs/flow.md) covers server setup, external observation and optional managed control.

## Personal settings

Use the gear in the top right to switch between **Midnight**, **Daylight** and **Dusk**. The appearance and three defaults below are saved immediately for this user, separately from the survey file.

![Theme picker and survey defaults in the offline preview with Dusk selected](docs/settings.png)

| Setting | Default | Effect |
| --- | --- | --- |
| Opening band | Auto | Select the associated band if visible, otherwise prefer 5 GHz or the first available band. Choose 2.4, 5 or 6 GHz to open there instead. You can switch tabs during the scan. |
| Minimum signal | All signals | Filter the plot and table by RSSI. A selected minimum hides weaker and unknown signals. Band totals, raw readings, review and exports still include the full scan. |
| Sample duration | 10 seconds | Start new survey measurements with a 5, 10, 15 or 30 second window. The Survey toolbar can override this for the current session. |

**Restore defaults** resets the theme and these three choices. It leaves the survey targets and update preference alone. Desktop preferences are stored in `preferences.json` under `~/Library/Application Support/PiNT Beacon` on macOS or `%LOCALAPPDATA%\PiNT Beacon` on Windows.

## Collect a real case

1. Open the folder menu and rename **Nearby Wi-Fi** for the site, or choose **New live survey** to start again. Use **Save** in that menu to create a `.beacon` file. Changes then save automatically. An asterisk marks pending changes. Use **Save as** to keep a separate copy.
2. Under **Settings → Wi-Fi permissions**, allow the radio to identify networks. On macOS choose **Request access** for **PiNT Beacon Radio**. On Windows allow Location services and desktop app access. Check the associated AP under **Survey**.
3. At the problem position, choose 5, 10, 15 or 30 seconds. Select **Capture sample** or click a point on an imported plan. Add a room and notes, then stay still. The position labels your physical reading. Repeat in a known-good location.
4. On **Frequency map**, choose **Scan now** and label the location. Scan after the timed measurement to avoid interrupting it. Keep one scan from before and one from after a change. A scan can briefly disrupt active traffic.
5. In **Review**, check the targets and record the symptom, device, expected behaviour and checks already tried. Export the handover. Include the workspace when the receiving engineer needs the original measurements or plans.

### Survey

Choose **Stationary** to capture a timed pin or **Walk** to record the laptop's link as you move. For a walk, choose the floor, press **Start walk** and tap where you are. Tap at each turn. The [walking survey guide](docs/walking-survey.md) explains placement, interruptions, saving and the offline example.

- See the current association, RSSI, noise, SNR, channel and width, PHY, security, Tx/Rx rates, MCS, streams and interface details where available. The capture records a timestamped trace and counts observed BSSID transitions. A change alone cannot measure roam duration or establish why a call dropped.
- Import PNG/JPEG drawings or PDF pages (PDF import requires macOS 13+ on Mac). Each plan is stored as an image up to 4096 pixels on its longest side. Drawings stay as PNG. A large photo or scan is stored as JPEG, and Beacon 0.8.0 and earlier cannot open a survey that contains one. Use Fit, zoom, scroll or right-drag. Select a pin or table row to inspect samples, edit a note or run a speed test. Shift-click a pin to repeat at the same coordinates. **Remove plan** takes a drawing out of the survey unless a walk uses it. Its measurements stay but lose their place on the plan.
- A user-started test sends payload to an authorised [OpenSpeedTest server](https://github.com/openspeedtest/Speed-Test#server-requirements). Use a wired LAN endpoint such as `http://192.168.1.20:3000`. Beacon’s own single-stream HTTP client measures payload throughput, median HTTP latency and successive latency variation. It applies no overhead correction. Expect different numbers from a multi-stream browser test. Each direction is limited to 128 MiB of measured payload or roughly five seconds, with additional time possible for socket operations. If the upload fails, Beacon keeps the latency and download results and shows the reason. Cancellation takes effect between operations. Closing Beacon also cancels the test.
- The system route may use Ethernet or a VPN. The history records Wi-Fi context before and after every completed test. It flags a change, or says when Beacon could not check for one. Throughput stays separate from negotiated link rate and live interface traffic.

### Frequency map

Select 2.4, 5 or 6 GHz. Height is received signal in dBm. Horizontal span is nominal channel width. The primary channel and its frequency are in the table. The double slash compresses the gap between channels 64 and 100. Select a shape or row to see the centre frequency, overlapping ranges, security, advertised load, client count, country, raw information elements and other fields supplied by the adapter.

A dashed vertical marker means only the primary frequency can be placed reliably. For standard 40/80 MHz groups on 5 or 6 GHz, a centre derived from the primary and width is labelled `center_source: channel plan`. Split 80+80 MHz operation uses two ranges. Puncturing data, where reported, is retained in the details. The plot shows the nominal channel envelope.

Use **Scans** for previous snapshots. Timed scans run on the latest live map and pause when you inspect an older scan, open a dialogue or switch pages. Search and band selection survive refreshes. Each session keeps the latest 60 timed scans alongside the initial scan, manual captures and any previously loaded evidence. Reopened workspaces start on Manual so inspecting an existing file cannot add observations from the current site. Choose an interval to resume. The pins and scans CSV exports the full scan history. Use **Walk CSV** for routes.

These are OS scan snapshots. Counts include multiple BSSIDs that can belong to the same physical AP. Overlapping ranges do not measure airtime, spectrum energy, contention or non-Wi-Fi interference. AP-reported BSS load, if supplied, is a separate field. The OS may return cached or incomplete results. On Windows, a beacon last heard before the scan started is faded and marked **older**. Secondary coverage and **Compare scans** leave it out.

### Three ways to review the evidence

| Tool | What it tells you |
| --- | --- |
| **Survey checks** | Compare average RSSI and SNR with your requirements. Inspect the strongest other BSSID heard on the same SSID and band during each scan. An alternate radio needs separate verification for roaming suitability. |
| **Compare scans** | Match BSSIDs between any two snapshots. Inspect which appeared, disappeared or changed, including signal deltas, security, channel placement and width. Missing identifiers are excluded. A detail that only one scan reported does not count as a change. |
| **Handover** | Write an incident summary with the observed symptoms and checks already tried. Export a standalone, printable HTML report containing measurements, exceptions, next checks and throughput findings. |

The editable starting points are −67 dBm for signal and secondary coverage and 25 dB for SNR. Adjust them for the client and application. Missing readings stay blank. Missing link readings can produce an incomplete result. See [design evidence and platform trade-offs](docs/design.md) for how the public ECSE material informed these choices.

## Data, sharing and updates

`.beacon` is versioned, unencrypted JSON containing the drawings, positions, case notes, radio observations, thresholds and test history. Workspaces are capped at 96 MiB. The application saves via a temporary file in the destination folder. On macOS, saving keeps an existing file’s group, permissions and access rules, and follows a symbolic link to the original. Beacon does not replace a read-only file. Use **Save as** to keep your changes in another file. A file last saved by v0.7.0 or earlier can be opened only by the account that saved it, until you change its permissions in Finder. Keep a backup before a long survey. Opening a document leaves capture and scanning idle. Selecting Survey resumes the live link display. The optional Lab section contains experiments and run evidence. Demo readings remain separate.

Before replacing an open survey, Beacon checks the file against the contents it last opened or saved. If it detects a change or a missing file, autosave pauses. Choose **Save As** with a different filename to keep your draft and continue working in the copy. Choose **Reopen** to load the current file from disk after confirming that you want to discard your edits. Cancelling either choice or failing to read the file leaves your draft open. Save a copy before closing Beacon if you want to keep those edits.

Use one editor at a time on shared or synchronised folders. The local save lock cannot coordinate other applications or computers that sync changes later.

- **Walk CSV** contains all walk readings, tap positions, estimates and events. **CSV** contains stationary measurement and beacon records, traces and test history. **Excel** includes a linked index, room worksheets, samples, beacons, throughput and a validated Wi-Fi 5/6 MCS calculator. Its reference rates describe full-channel single-user operation. MCS alone cannot determine throughput.
- In survey reports, **Avg Tx**, **Min Tx** and **Max Tx** describe transmit PHY rates. Traffic counters and download or upload tests measure different things. Rates use decimal Mbps. Survey CSV keeps fractional seconds. Excel displays UTC to milliseconds. Unzoned or invalid times remain text even under UTC headings. Raw JSON retains the original values.
- Review location names, SSIDs, BSSIDs, IP addresses, server details, drawings and notes before sharing. The HTML summary omits raw traces and plans. Free text may still identify a customer. Share only through approved channels.
- Beacon runs locally without a listening web server, geographic tracking, account login or automatic uploads. The optional Flow controller opens a temporary authenticated listener only when explicitly authorised. The app never asks for Wi-Fi passwords or reads packet payloads. Use it only where authorised.
- **Settings → Check for updates** looks for stable releases in the PiNT Beacon GitHub repository. Checking on launch is opt-in. Private repositories require an existing GitHub CLI sign-in. A compatible ZIP must match the expected platform name, size and GitHub SHA-256 digest. This checks integrity against GitHub’s metadata and does not independently authenticate the publisher. The download preserves macOS quarantine or Windows Mark of the Web. Save your survey before installing manually. No update is run automatically.

## Contributing

PiNT is an actively developed, open-source toolkit for network engineers. Your contributions help us improve Beacon’s reliability and check how it performs in the field.

Found a bug, tested a new device or have feedback? [Open an issue on Beacon’s public tracker](https://github.com/ReeceRRG12/PiNT-Beacon/issues).

- **Bug reports** should include the Beacon and OS versions, device or Wi-Fi adapter model, steps to reproduce, what you expected and what happened.
- **Sanitised field results** help us check new devices. Tell us what you tested and what worked or failed.
- **Constructive feedback** is most useful when you describe your goal and what would help.

Leave out secrets, credentials, client details, network identifiers, floor plans and raw captures. **Keep suspected vulnerabilities out of public issues.** Ask the maintainer for a private reporting channel before sharing details.

## Run from source

Use CPython 3.14.11 on both platforms. Choose x64 on Windows 11. For a full Mac build, use Apple Silicon on macOS 13 or later with the Xcode Command Line Tools. The pinned PDFium wheel needs 13 even though the packaged app can skip it on Monterey. Source builds use the OS web view and native radio APIs. A physical Wi-Fi adapter is required for live telemetry. VMs frequently expose only Ethernet.

**macOS**

```sh
python3.14 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python app.py
```

**Windows PowerShell**

```powershell
py -3.14 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe app.py
```

### Build and verify

Before each release, check that the standalone Windows command in [Launch Training](docs/spectrum.md#launch-training) matches the new EXE filename. Using the project environment on the target OS, run the following commands. The Node check uses the built-in test dependencies only and is optional for running Beacon.

```sh
python -m pip install -r requirements-build.txt
python -m unittest discover -s tests -v
node tests/analysis.cjs
node tests/report_context.cjs
node tests/av_feedback.cjs
python tests/av_smoke.py
node tests/map_search.cjs
node tests/identity.cjs
node tests/survey_edits.cjs
node tests/survey_races.cjs
node tests/stale_save.cjs
node tests/survey_time.cjs
node tests/walk_model.cjs
node tests/walk_capture.cjs
node tests/walk_report.cjs
node tests/lab_import.cjs
node tests/lab_timeline.cjs
node tests/spectrum_lab.cjs
node tests/spectrum_lessons.cjs
node tests/spectrum_plot.cjs
node tests/spectrum_reference.cjs
node --expose-gc tests/spectrum_soak.cjs
node tests/spectrum_trace.cjs
python tests/spectrum_smoke.py
node tests/lab_plan.cjs
node tests/lab_run.cjs
node tests/lab_compare.cjs
node tests/lab_io.cjs
node tests/attenuation_model.cjs
node tests/attenuation_session.cjs
node tests/attenuation_export.cjs
python tests/attenuation_smoke.py
python tests/attenuation_smoke.py --preview
python tests/attenuation_library_smoke.py
node tests/flow_import.cjs
node tests/flow_native.cjs
node tests/flow_analysis.cjs
node tests/flow_control.cjs
python tests/flow_smoke.py
python tests/flow_smoke.py --preview
python tests/flow_native_smoke.py
python tests/lab_smoke.py
python tests/iperf_smoke.py
python tests/desktop_smoke.py
python tests/live_map_smoke.py
python package.py
python app.py --preview dist/Preview.html
```

The desktop checks use simulated readings. On a Mac, run `python tests/desktop_smoke.py --monterey` to exercise the fallback for older WebKit and the image-only floor plan picker. The live map check waits for a real 15-second timer and writes preferences to a temporary directory.

On macOS, `python package.py` verifies and compiles the [included iPerf3 source](vendor/README.md) and produces an app, ZIP and DMG. Run `python package.py --dmg-only` to package the existing app into a fresh disk image. On Windows, `python package.py --onefile` verifies the bundled x64 client and its runtime and produces both the ZIP and standalone EXE. Output goes into `dist/` with checksums. Distribute the licence and third-party notices alongside the standalone EXE.

The optional `--live-map` flag has the same effect as normal launch. The application also accepts `--smoke` to load the demo chart and table in a hidden window and exit. See [field verification](docs/design.md#field-verification) for the remaining hardware checks.

## Licence

PiNT Beacon is released under the [MIT License](LICENSE). Bundled dependencies retain their own licences. See [third-party notices](THIRD_PARTY_NOTICES.txt) for the components and terms included in the downloadable builds.

[Buy me a PiNT](https://ko-fi.com/pinetworktools)

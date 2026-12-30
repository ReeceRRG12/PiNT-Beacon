# PiNT Beacon | PiNT Flow field guide

For video bitrates, see [AV video path](av.md). That Lab tool uses a separate supervised UDP test and the shared AV v1 result format.

Beacon 0.9.3 bundles the PiNT Flow 0.6.7 client. Beacon 0.6 and later can discover PiNT Flow 0.5 servers. A compatible Flow 0.4 server works by manual IP. The [Beacon v0.5.5 release](https://github.com/ReeceRRG12/PiNT-Beacon/releases/tag/v0.5.5) requires manual IP entry and places the port and rate options under **More settings**.

## LAN speed test

Use a trusted network. Test only with a computer you control. The first connection consumes the server’s test slot. Flow does not verify the other computer’s identity. The speed test has no rate cap and may slow other traffic.

1. On the other computer open **Flow → Server → LAN speed test**. Select the LAN address, keep **Advertise via mDNS** ticked and choose **Start server**.
2. In Beacon open **Lab → Test a PiNT Flow server**. Check the local interface, especially when Wi-Fi and Ethernet are both connected. Beacon selects it for you only when there is one eligible address. Use **Refresh interfaces** if your connection changes.
3. Choose **Find servers**. Match the IP and port to the other computer, then select that row. Beacon uses the advertised test mode. **Change server** returns to the list.
4. Confirm authorisation. On Windows, tick **Enable experimental Windows live test**. Choose **Start speed test**. Beacon uploads for ten seconds and then downloads for ten seconds using one TCP stream. Choose **Stop** to end the test early.
5. Read the upload and download rates in Mbps. Each rate uses the bytes and elapsed time recorded by the receiver, including any final data still in transit. A missing direction stays unavailable. Results stay in the dialogue. Start a new server session for another test.

Beacon allows up to three seconds for data still in transit in each direction. If the receiver starts timing late, the rate may read too high. If the last data arrives more than a second after the planned end, the rate includes that wait. Beacon flags both conditions alongside the affected rates.

### Finding a server

**Find servers** browses `_pint-flow._tcp.local.` on the chosen IPv4 interface for about three seconds. It uses mDNS on UDP 5353. Searching and choosing a row make no TCP connection. Only **Start** uses the test slot. Results are a snapshot. The list expires 30 seconds after the search begins. Choose **Search again** if a server has restarted or another client may have used it.

If the list is empty, check that Flow is waiting, local network access is allowed and both computers share a network that carries multicast. Older servers, iPerf3, managed sessions and incompatible test settings do not appear. Demo, Training and browser preview stay offline.

Choose **Enter IP manually** to bypass discovery. Enter the server’s LAN IPv4 address, TCP port (usually 5202) and matching test mode. Port 5201 is reserved for iPerf3. Changing the interface, destination or test settings clears authorisation.

### Limited test

For a short diagnostic, select **Limited test** in Flow before starting the server. Beacon needs at least two seconds and 1 Mbps per direction. Select that server in the list, or use **Enter IP manually → Test mode → Limited test**. The initial rate is 1 Mbps. Where a higher rate is available, choose a whole number up to 100 Mbps within the server’s limit. Beacon rounds the advertised maximum down to whole Mbps.

Choose **Start limited test** after authorising. This checks transfer at a set rate for two seconds each way. A capped result cannot establish maximum link speed.

For a source build, install the requirements in a fresh environment. Beacon accepts only the bundled [Flow 0.6.7 wheel](../vendor/README.md#pint-flow-067) for LAN tests and managed control.

## Optional iPerf3 test

1. On the PC, select **iPerf3** explicitly in Flow 0.4. For older versions without a bundled helper, select a trusted executable in **Settings**. In **Server**, set **Bind address** to the PC's LAN IPv4 address. The default `127.0.0.1` only works on that PC. Select port 5201 or your authorised port. Choose **Timed** for repeats, then **Start server**. Allow enough time for the review and both tests. Restrict access to the intended test network.
2. Open Beacon normally and choose **Lab**, or start with `--lab` to skip the initial scan. Under **Test a PiNT Flow server**, select **Use iPerf3 instead** and enter the same address and port. Check direction and planned band. On Windows, tick **Enable experimental Windows live test** before **Review test**. A standard server needs no pairing invitation or managed control port.
3. Choose **Review test** and save the workspace when prompted. The default is one TCP stream with 2 seconds of warm-up and 10 seconds measured. Check any duration and rate limits on the server. To change the settings, choose **Customise**. On Windows, tick **Enable experimental Windows live test** in the iPerf3 tab before review. Both packages use the built-in client unless you choose an override. When running from source on either platform, choose **Set up test** and follow the [external client instructions](iperf3.md#run-from-this-computer).
4. Check the client interface, local address and route. Tick the authorisation box and choose **Start**. Inspect receiver Mbps, then **Repeat with new code** and change direction to test the return path. Restart an expired or one-test server first. Stop the server on the PC when finished. These standard results appear under **iPerf3** and stay separate from managed Flow groups.

Training and the browser preview stay offline. To connect to a real server, launch Beacon normally or with `--lab`.

## Five minutes offline

[Start the desktop app with `--training`](spectrum.md#launch-training). From source, you can also run `python app.py --preview dist/Preview.html` and open `dist/Preview.html` in a browser.

1. **0 to 1 minute.** Choose **Lab → Flow Training**. The four stations, two APs and five attempts are all simulated. Choose **Aligned · shared** under **Review attempt**.
2. **1 to 2 minutes.** In **Run timeline**, choose the RTT spike at 16 seconds. A1 shows 91 ms and its receiver interval falls to 20 Mbps. Check the note, BSSID and signal at the same cursor. The waterfall shows relative power in dBFS. The client signal is in dBm.
3. **2 to 3 minutes.** Drag from 15 to 17 seconds or enter those bounds and zoom. Focus the plot and use Home and the arrow keys. Reset the range and inspect the spectrum gap at 19 seconds. A gap gives no reading.
4. **3 to 4 minutes.** Inspect **Association changed**, **One station missing** and **Clock unverified**. Look for the BSSID transition, the smaller roster and the separate unaligned trace. None qualifies for the shared-channel penalty.
5. **4 to 5 minutes.** Choose **Compare**. The shared median is 170 Mbps and the separate median is 200 Mbps. The signed penalty is +15%. Inspect the AP totals, station summaries and exclusion reasons. On the desktop, use **Export** to try printable HTML and CSV with redaction selected.

Preview sessions are temporary. Use the desktop for file import and saving.

## From a wired Pi to a saved pin

1. Connect the Pi to the authorised wired test LAN. Check the switch port, negotiated speed, spare capacity, server address and access restrictions. Record those checks in the Lab method. Verify the expected aggregate load over Ethernet before drawing conclusions about Wi-Fi.
2. For a single standard test, enable an ordinary iPerf3 server on the Pi. Where the operator has a shell and a trusted iPerf3 installation, `iperf3 -s -1 -p 5201` accepts one test. Limit access to the test network. This path needs no Flow installation. **Quick · OpenSpeedTest** requires its own HTTP service.
3. Connect the laptop to the AP under test. Leave the management hotspot. Verify the client BSSID and check for VPN or Ethernet routing. In **Survey**, capture a sample at the position, save the workspace, select the pin and choose **Standard iPerf3**. Stay at that location.
4. Enter the wired IPv4 address and port. Save a friendly endpoint name and expected connection if useful. A saved address can change owner. Verify it again. Follow the [engine and route review](iperf3.md#run-from-this-computer). Check the client address, interface, direction, load, warm-up, duration and optional probe before authorising **Start**. Upload goes to the Pi. Download runs towards the laptop.
5. Inspect **Throughput history** for the receiver rate, available latency and loss, and link changes. Keep the Tx PHY rate separate. Restart the one-shot server before **Repeat iPerf3**. Save and reopen to check both attempts. **Runs → Test path** offers the same choices for an existing Lab attempt.

For a single managed or external test choose **Flow · Managed or external** at the pin, select 2.4 or 5 GHz, then **Prepare Lab attempt**. The pin stays linked to the one-client attempt. For 6 GHz use the standard test. A remembered managed server ID is a reference only. Each new session requires fresh approval.

## WLAN-001 in the field

Choose **Lab → New experiment** and one station per AP for the pilot. Record the method, criteria, wired baseline and expected BSSIDs before measuring. Save the workspace. Repeat in a separate plan with two stations per AP. Multiple streams on one client still count as one station.

- Follow the [six scenarios](lab.md#wlan-001), including A alone, B alone on each channel and B present but idle. Use 20 MHz where permitted. Test 36/36 against 36/44 on 5 GHz, then 1/1 against 1/11 in a separate 2.4 GHz experiment.
- Keep positions, transmit power, client identities, direction, traffic settings and phases fixed. Try 2 seconds of warm-up and 10 measured in the pilot. For the full comparison use five repetitions with 10 seconds of warm-up and 120 measured. Record background changes. Keep uncapped TCP capacity, capped TCP and fixed UDP separate. A rate ceiling can hide spare capacity.
- Choose **Flow**, select the planned repetition and optional pin, then **Prepare attempt**. Use one of the two paths below. Keep the same experiment code across comparable scenarios and use a fresh attempt code for every repeat.
- In **Runs → Observations** record each client's actual BSSID and independent evidence of uplink and downlink OFDMA scheduling. The planned AP, observer laptop and remote station have separate identities. An OFDMA setting, RF energy or a change in throughput cannot establish scheduling or identify an interferer.

### External Flow and offline import

**Copy run sheet** provides the assignments and unique code. Enter the code in the Flow notes. Beacon uses it to pick the attempt when you import, and warns you if the results name a different one. Start and stop traffic in Flow. **Observe external test** starts a Beacon timer with optional passive readings from this laptop. Stopping or cancelling observation leaves Flow running. **Mark measured window** records the actual UTC bounds for reference. Neither action proves synchronisation.

1. Save one portable `network.run/1` JSON per client and, if available, the controller's `network.group/1` JSON. The group report supplies the roster and source totals. Individual records supply the intervals.
2. In the desktop experiment choose **Runs** or **Flow → Import Flow results**. Select up to four client files and the optional group together. Stock iPerf3 JSON belongs under **iPerf3**, Lab CSV under **Import CSV** and workspaces under **Open**.
3. Review origin, IDs, profile, phases, measured durations, roles, path, warnings and clock quality. Choose the exact attempt or label a retrospective repetition. Confirm the optional pin and assign each endpoint to its station and AP. Check stable IDs with the operator. Names and addresses alone do not establish identity. Results attached to a cancelled or interrupted attempt stay out of comparisons.
4. Confirm the assignment and choose **Attach evidence**. Save, reopen and inspect both the timeline and **Compare**. Duplicate records make no change. Conflicting IDs require review. Keep the original intact and use a genuine new run ID for a repeat. Recovered results must match the same group and run IDs. If evidence went to the wrong attempt, choose **Detach evidence** and import the original files again.

For an offline practice import select `simulated-client-a.json` and `simulated-client-b.json` in `tests/fixtures/flow/`. Select a two-client shared scenario and map one client to each AP. Live plans receive a separate simulated copy. The sender-only example belongs to another group.

For Flow 0.4, import [the native example](../tests/fixtures/flow-04-offline-example.json) on its own. In **Channel comparison**, choose **A alone** and map the client to AP A. The `PiNT Flow TCP/1` example has `simulated` as both source and outcome. Beacon shows **SIMULATED · completed** and keeps both directions in the simulated plan. Failed, partial and cancelled attempts remain outside comparisons. A simulation measures no network traffic. Keep private invitations out of all files.

Importing native records starts no connection. For a new native test, use the same mode on both computers, either **LAN speed test** or **Limited test**. Choose **iPerf3** for a stock test.

### Managed Flow control

The [published integration contract](https://github.com/ReeceRRG12/PiNT-Flow/tree/v0.1.0-beta.4/docs/integration) provides `flow.control.Controller` and `network.control/1`. Beacon uses that implementation for invitations, pairing, clock checks, scheduling, collection, cancellation and recovery. It keeps a dedicated Flow store in the user's Beacon application data under `Flow controller`. Keep that directory private and on this controller.

Choose **Check managed control** to confirm that Beacon can load Flow 0.6.7. If unavailable, use the external run sheet and import the results. For source builds, install Beacon's requirements in its own virtual environment. A separate desktop installation alone cannot provide the Python import. Standard iPerf3 tests and offline import work without this library.

1. In a fresh live attempt, choose **Check managed control**. This check leaves the network idle. Select the controller's assigned local IPv4 address and a distinct control port, usually 5210. Save the workspace, authorise the temporary listener and choose **Open controller**. Use an authorised lab network. Restrict the traffic ports separately. On Windows also opt in to experimental live work.
2. Use **New private invitation** once per device. Transfer it privately within two minutes. Follow [Flow's managed host and client instructions](https://github.com/ReeceRRG12/PiNT-Flow/blob/v0.1.0-beta.4/docs/managed.md) on the wired server and each client. Use the same approved settings and pool size, for example ports 5201 to 5202 for two clients. Leave the engine, source selection and probes with each endpoint. Refresh the roster, compare the six digits directly with each device and approve only a match.
3. Assign each ready client to a planned station. Check the server ID, actual interfaces, destination, capacity and phase settings under **Review group**. Use a finite rate per client per direction. Confirm any reduced membership explicitly. Authorise the plan, then choose **Start managed test** once. Flow owns the job. One start covers one repetition.
4. Watch progress and record timestamped notes. **Request managed cancellation** asks Flow to stop. If status is uncertain, check the endpoints directly. **Reconcile group** checks status without repeating Start. If Beacon confirms that nothing was sent, review and authorise the plan again. If status remains uncertain, do not start again. For a missing result, choose **Recover this group** beside the client. If it shows Missing, invite it again, check it has the same ID and approve it first. Never repeat Start to retrieve data.
5. If Flow cannot save a result in its local history, **Retry archive save** uses the result already held on this controller. It does not contact the client. Attach the evidence to the survey and save it even if the archive is unavailable.
6. Choose **Review Flow evidence**, check assignments and **Attach evidence** before **Close controller**. Closing ends recovery for that session. A reopened file remains idle. Retrieve any later results from Flow by offline import. Use **Repeat with fresh code** for a new test.

## Reading the evidence

The timeline uses local monotonic offsets. For cross-host display Beacon subtracts the measured endpoint clock offset from UTC and shows the uncertainty. It separates unverified clocks, unrelated observations and unmatched spectrum. A measured UTC boundary, a plotted event and the operator's reference window have different roles. A cursor match alone cannot qualify a total.

**Compare** checks the same population, workload, phases, direction and repetition. It discards omitted warm-up and uses only whole receiver intervals. Every two stations must start and end an interval within 25 ms of each other, with both stations' clock and engine errors added. This is Flow's own limit, and a lower one in the group report applies instead. Live evidence needs bounded receiver timing and guaranteed overlap. Each pair of intervals must overlap for a positive time even after subtracting the timing errors. Touching edges do not count. The longest contiguous qualifying block wins. Gaps stay missing.

Clock uncertainty can leave out one interval at each end of a live test, and the result still counts as complete. A live group therefore needs at least three intervals. A receiver window can run up to three seconds past the plan, because it includes data still in transit, and stations need not finish together. Flow's own report is stricter. It marks a group as partial if more than 25 ms is left unmatched, and Beacon then keeps that run outside the medians.

At steady rates the 25 ms can change a two-station total by up to about 0.3% over eight seconds, or 2.5% over one, so longer tests are more exact. The window shown is the average of the stations' boundaries.

The comparison uses the scenario names recorded at the time and lists the runs behind each median and penalty. Beacon divides the total received bits by the shared elapsed seconds and one million. Each matched window contributes its mean corrected endpoint duration once. Single-client controls can use their own receiver summary. The Flow controller always marks a group of one as partial, because it has nothing to match. Beacon does not count that against it. Flow's supplied total remains labelled separately. Partial coverage, changed paths, missing clients and unverified origins stay available for inspection outside matched medians. Compatible UDP loss uses summed counts. There is no averaging of percentiles or pooling with manual, CSV or raw iPerf3 measurements.

The signed penalty is `100 × (1 − shared median / separate median)`. A positive value means lower shared goodput. A missing or zero separate median gives no percentage. Check the valid count and range before interpreting a change.

**Data limits.** The local Draft 2020-12 schema and three examples match Beta 4. Files are limited to 16 MiB each, 60,000 intervals, 60,000 latency samples and 100 summaries per record. Counters above 9,007,199,254,740,991 are refused to avoid silent rounding in the web view. Portable records stay inline in `run.flow` version 1 under the existing 96 MiB atomic workspace limit. Keep raw logs outside Beacon. Redaction is selected by default for Lab exports. Review each report before sharing. The workspace and original group report contain private identifiers.

## Compatibility and test coverage

The following results describe the earlier 0.5.0 release and its dependencies.

| Component | Exercised | Limit |
| --- | --- | --- |
| Beacon v0.5.0 | Apple Silicon macOS 27.3, Python 3.14, WebKit, source and ad hoc signed app, ZIP and DMG | Minimum macOS 26.0. Windows 11 x64 live tests are experimental. Physical Windows Wi-Fi testing remains outstanding. |
| PiNT Flow v0.1.0 Beta 4, `pint-flow 0.1.0b4` | Verified release wheel, CLI, `network.run/1`, `network.group/1` and authenticated `network.control/1` with two and four real loopback clients | One machine, temporary stores and stubbed Wi-Fi queries. No physical multi-host or Linux service test. |
| iPerf3 3.22.2 | Built-in Mac client and external client tested separately against Flow Server, one second of standard TCP each way. Managed TCP at 4 Mbps per client for two seconds with 0.5 s intervals | Traffic stayed on `127.0.0.1`. UDP and route faults used fixtures. |
| PiNT Hardware | No version tested. Standard iPerf3 and a Flow-enabled host are separate options. | Physical Pi, switch, APs, hotspot, VPN and USB receiver remain field checks. |

### Verification

- [x] **Offline import.** Opened a legacy workspace in WebKit, previewed both published simulated clients, checked refusal without confirmation, saved, reopened and reimported without duplication. Invalid versions, malformed records, unsafe content, oversize data and conflicts have automated coverage. Genuine loopback exports passed original and redacted round trips.
- [x] **Survey and Lab.** Reviewed and ran real standard upload and download over loopback. Automated checks covered missing engines, denied authorisation, changed routes, abort, repeat history and scan restoration. No controller is required for standard tests.
- [x] **Timing and comparison.** The existing 175 Mbps over two interior seconds passed. The published clients gave 80 + 90 = 170 Mbps. The 200 Mbps comparison gave +15%. Tested rounding, gaps, sender-only data, excessive uncertainty, missing stations, absent spectrum and zero denominators. In one real two-client capture Flow reported 8.372 Mbps. The corrected starts differed by 3.479 ms. Beacon kept the source value and withheld its own total under the stricter boundary rule it had then. That pair fits the current 25 ms limit, but the two second test is too short to leave an interval inside the guaranteed overlap, so there is still no Beacon total.
- [x] **Control and fallback.** Real Beta 4 sessions returned all expected clients and a group report at both roster sizes. Automated fault cases covered missing capability, refusal, reduced groups, lost replies, incomplete starts, failed cancellation, reconciliation and duplicate prevention. The managed WebKit exercise used a controller double with real records. The independent loopback exercise used Flow itself. External timing, cancellation and offline review passed.
- [x] **Regression checks.** Python and Node suites passed. Desktop, Lab, iPerf3, live map, Spectrum, Flow and standalone preview checks passed, including keyboard zoom and a 510 px window. The 60,000-sample reader check took about 1.9 s initially and 0.07 s on recheck, with about 74.5 MiB peak process memory in that isolated test. Package checks covered signature, ZIP, DMG, both checksums, hidden launch and byte-identical source and frozen previews. No long soak or physical validation was run.

### Where the changes live

| Area | Files |
| --- | --- |
| Server discovery and LAN tests | `app.py`, `beacon/flow_discovery.py`, `beacon/flow_native.py`, `ui/flow_native.js`, `ui/flow.css` |
| Native import, storage and controller | `app.py`, `beacon/flow.py`, `beacon/flow_control.py`, `beacon/lab.py`, `beacon/workspace.py`, `ui/run-v1.schema.json` |
| Survey and Lab | `beacon/iperf*.py`, `ui/path_test.js`, `ui/survey.js`, `ui/lab*.js`, `ui/actions.js`, `ui/core.js`, `ui/review.js` |
| Review, Training and exports | `ui/flow*.js`, `ui/flow*.css` and the existing `ui/spectrum_lab.js`, `ui/spectrum_plot.js` and `ui/spectrum_ui.js` |
| Build and verification | `requirements.txt`, `package.py`, `THIRD_PARTY_NOTICES.txt`, `tests/fixtures/flow/`, Flow suites, desktop and iPerf3 tests, Lab export tests |
| Guides | `README.md`, `docs/lab.md`, `docs/iperf3.md` and this guide |

Run the [source checks](../README.md#run-from-source) in the project environment. For explicitly authorised loopback checks use `python tests/iperf_loopback.py /absolute/path/to/iperf3` and `python tests/flow_loopback.py --engine /absolute/path/to/iperf3 --clients 2`, then repeat with `--clients 4`. The managed check requires the bundled Flow 0.6.7 library.

The first field check is a saved standard pin upload and download against the wired Pi. Verify the route and association on the laptop, then repeat the two-client pilot before progressing to four stations.

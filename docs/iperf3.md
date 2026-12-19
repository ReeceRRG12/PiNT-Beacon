# iPerf3 in Lab Mode

The v0.3 desktop app adds an optional **iPerf3** tab to a live Lab experiment. Choose **Lab → New experiment** or resume an existing one. Launch with `python app.py --lab` to skip the initial map scan and update check. Use **Save as** to keep an older workspace untouched. The simulated example and offline preview have no iPerf3 controls.

## Choose a measurement

| Profile | Question | Check |
| --- | --- | --- |
| Wired baseline · TCP | Can the server and wired path carry the expected combined traffic? | Connect the test client over Ethernet. Enter the wired link capacity under **Plan → Edit method** first. Check the route, measured receiver rate, percentage of link speed, CPU and switch counters. Record spare capacity in Plan. |
| TCP saturation | How much receiver goodput can the path sustain? | Hold direction and streams constant. Repeat each condition. Check sender retransmissions where reported. |
| UDP fixed load | How does the application behave under the same offered traffic? | Hold target rate, datagram size, direction and streams constant. Compare delivered Mbps, receiver loss and jitter, and the separate ICMP measurements. |

For example, compare a 20 Mbps UDP load using 1,200-byte datagrams with a TCP saturation run at the same location. A fixed load can exceed delivered traffic. The entered UDP rate is per station. Beacon divides it by the stream count and rounds down to whole bits per second per stream, as [ESnet applies the bitrate limit separately to each stream](https://software.es.net/iperf/invoking.html). A 20 Mbps target with two streams requests `-b 10000000` on each. Large datagrams may fragment. A TCP test with four streams still represents one station.

### Run from this computer

1. Use a trusted iPerf3 installation outside the project and workspace folders. **Detect and review** checks Apple Silicon Homebrew, Intel Homebrew, MacPorts and `/usr/bin`. Use **Select executable and review** for a different installation. Selecting a trusted executable allows Beacon to run its version and help checks. Beacon never installs a tool, starts a server or changes a firewall. iPerf2 is incompatible.
2. On Windows, JSON import needs no binary. For each live test tick the experimental option and select a compatible local `.exe`. ESnet [does not officially support Windows](https://software.es.net/iperf/faq.html). Physical Windows testing is outstanding.
3. Select **New run code** in the history list. Choose a planned repetition with the correct loaded groups. Pick the station and AP that this laptop represents. Wired checks use a separate wired client. Set the expected BSSID in Plan if known. The first entry or command list captures a plan snapshot. Use a new code for every repeat.
4. Enter an authorised local server IPv4 literal. Controls accept private IPv4 ranges, loopback, benchmarking and documentation ranges. No hostnames or DNS. The first station uses the first port, each additional station the next port. Choose direction relative to the client, 1 to 16 streams, 1 to 600 measured seconds and 0 to 60 omitted seconds. Upload sends to the server. Download uses `-R`.
5. Optionally enter a **wired ICMP target** that you have permission to probe. Leaving it empty disables the probe. Save the live workspace, review the exact command, interface, source address, route, BSSID and warnings for each destination. Check Ethernet, VPNs, unknown paths and unexpected associations before proceeding. The OS chooses the route. A passive Wi-Fi reading can be unavailable. It never proves the connection stayed on that AP.
6. Confirm authorisation and choose **Start**. Beacon pauses automatic scans through idle, traffic and recovery. It rechecks the executable before launch and checks interface, source and gateway before and during testing. A detected path change stops the measurement. Automatic scanning returns to the previous setting after cleanup. Review is required again for another launch.
7. Use **Stop test** if needed. Beacon controls only its own client and probe. A busy server, changed route, failed command, stop or timeout leaves partial evidence outside calculations. The client time limit is warm-up plus measured duration plus 15 seconds for setup and shutdown. Check the server process, port, matching version and route before repeating. Missing libraries or architecture mismatches require attention to the local installation. JSON import remains available.

## Two-client manual lab

Use a dedicated, adequately provisioned wired host, two authorised wireless stations and controlled APs. Examples use documentation address `192.0.2.10`. Substitute the lab address. Check permissions for TCP control and the chosen data protocol on each port. Use fresh filenames and a separate server process per station. These are operator commands, never launched by Beacon.

1. Complete the wired check in each intended direction. Confirm aggregate headroom with simultaneous wired clients if a single wired adapter is slower than the expected total. Record the capacity limit if you cannot demonstrate spare headroom.
2. In the standard WLAN-001 plan, assign A1 to AP A and B1 to AP B. Record channel, width, power and positions. Select **Both · shared**, set code `shared-01`, choose TCP download, one stream, 5 seconds omitted and 120 measured. Set first port 5201. Choose **Save profile and show commands**. Save the workspace. A copied command sends traffic only when you execute it.
3. On the wired host open two terminals and run one command in each. Each process serves one client and exits. Repeat this step for each new pair of tests, with fresh log names.

```sh
iperf3 -s -1 -p 5201 -J --logfile shared-01-server-A.json
iperf3 -s -1 -p 5202 -J --logfile shared-01-server-B.json
```

4. On the clients verify the assigned AP, wireless route, clock reference and measured-start logging method. Start the two commands together, one per client. Keep scans paused on both machines. Use `--logfile` as below or capture clean JSON stdout. With an older build lacking `--logfile` use output redirection to a new file.

```sh
iperf3 -c 192.0.2.10 -p 5201 -P 1 -t 120 -i 1 -O 5 -R -J --logfile shared-01-A.json
iperf3 -c 192.0.2.10 -p 5202 -P 1 -t 120 -i 1 -O 5 -R -J --logfile shared-01-B.json
```

5. Collect the files locally. Select **shared-01**, A1 and **Import JSON**. Check the preview before accepting, then repeat with B1. Beacon accepts one completed iPerf3 document or JSON event stream per file, up to 8 MiB, in UTF-8 or BOM-marked UTF-16. One station gets one complete result. For upload omit `-R` and use the separate receiver-side server logs for interval matching. Forward client intervals describe sent traffic. Never assign both ends of one test as two stations.
6. Set **clock evidence** on each result using the method below. Review the conservative overlap, number of matched intervals and their actual window. If any evidence is missing, keep the individual results. Never add the two full-test averages.
7. Repeat with **Both · separate** and a fresh code, then repeat the pair in the planned order. For UDP use fresh codes and change both clients to `-u -b 20000000 -l 1200` with one stream each, retaining the same direction. Check server CPU and wired saturation under load. Compare both individual and matched receiver measurements. Repeat any interrupted test with a fresh code.

### Clock evidence and overlap

Use an independent timing record on each reporting machine that identifies **measured zero after warm-up**. One example is a locally timestamped stream of receiver interval events against a common reference. Subtract the first non-omitted interval’s reported end offset from its corrected receipt time. Bound clock error, event delivery delay, scheduling, rounding and drift over the test. Record the corrected UTC instant to milliseconds, maximum error in milliseconds and timing source. Use clock offset observations before and after the run. If delays cannot be bounded, leave the fields blank. A countdown, file date, process launch or iPerf3 control connection timestamp alone cannot establish the start.

Beacon intersects the actual receiver windows after moving each start later and each end earlier by the stated error. It requires receiver intervals for every loaded station with matching protocol and direction. Both boundaries must match to the nearest millisecond, including each complete interval’s uncertainty within the conservative overlap. Maximum possible boundary spread must be at most 1% of the shortest interval. Beacon selects the longest contiguous matching block, weights each station’s rates by actual interval duration and sums those station rates. Partial bins, gaps and unmatched clocks cannot contribute. This conservative policy often leaves a total unavailable on independently started clients.

**Offline arithmetic check.** The synthetic fixtures `tests/fixtures/iperf/tcp-stream.jsonl` and `tcp-reverse.json` represent two receivers. With measured zero `2026-01-01T00:00:01.000Z` on both and 2 ms uncertainty each, guaranteed overlap is 3.996 s. Two complete interior seconds give 175 Mbps. The unmatched starts in `clocks.json` give no total. These are software checks only. Keep fixtures out of field evidence.

## Reading the evidence

- Receiver goodput is decimal Mbps. The parser uses the final receiver role and one interval SUM, excludes omitted intervals and never adds individual streams to a SUM. Reverse mode makes the client the receiver. Some older UDP output combines sent bytes with receiver loss and jitter. Ambiguous receiver rates stay unavailable. TCP retransmissions, UDP receiver loss and jitter, Wi-Fi retries and ICMP timeouts have different meanings.
- The optional ICMPv4 echo probe dispatches at most once a second with a 750 ms reply limit. It records 10 seconds idle, concurrent traffic and 10 seconds recovery. The loaded window is approximate. Streaming uses receipt of the start event plus warm-up. Final-only output estimates it backwards from exit and measured duration. Setup and transition samples outside that window stay in the raw log. Probe routing is OS-selected and unbound. ICMP may be filtered, deprioritised or follow a different path. Windows reports whole milliseconds.
- Valid raw RTTs supply the median (midpoint for even counts) and nearest-rank p95 and p99. Sort ascending and take the one-based rank `ceil(p × n)` with p equal to 0.95 or 0.99. Warnings flag fewer than 20 or 100 valid samples respectively. Timeout percentage is 100 times timeouts divided by valid replies plus timeouts. Probe errors are counted separately. Missing results stay unavailable and a timeout never supplies a zero RTT.
- **Compare** keeps iPerf3 station summaries separate from manual and CSV results. The run code opens interval details, original JSON, settings, local route, timing, exit information and probe evidence where available. Live output uses `--json-stream` only if advertised, otherwise `-J`. An interrupted workspace recovers the last saved checkpoint without launching anything. Final-only tools may produce no output before exit.
- Workspace files are unencrypted and limited to 96 MiB. Treat addresses, system details, test cookies, identifiers and logs as sensitive. The Lab report and audit CSV contain typed summaries. Raw iPerf3 and probe logs stay in the workspace. Redaction is on by default. Review exports before sharing.

The parser and interval matching live in `beacon/iperf_results.py`. Client validation and argument construction are in `beacon/iperf_tool.py`. The lifecycle in `beacon/iperf.py` has no dependency on the desktop UI. Platform route and ICMP adapters are in `beacon/iperf_local.py`. The implementation follows the [ESnet manual](https://software.es.net/iperf/invoking.html) and [JSON reporting code](https://github.com/esnet/iperf/blob/master/src/iperf_api.c).

# Lab Mode

Lab is a local workflow in PiNT Beacon for comparing controlled wireless experiments. It is available from v0.2.0.

Open **Lab** in the desktop app. To start directly in Lab without the normal map scan, permission request or launch update check, run `python app.py --lab` from the project environment. On macOS you can also run the packaged executable inside `PiNT Beacon.app/Contents/MacOS/` with `--lab`. Lab works without an adapter or Wi-Fi permissions.

Supply external traffic for **Runs**, or choose **Test path** for Quick OpenSpeedTest, [standard iPerf3](iperf3.md) or [PiNT Flow](flow.md). **Flow** accepts completed results offline and offers optional managed control on a supported desktop. Choose **Flow Training** on the Lab home screen to explore a four-station timeline without starting a test.

## Attenuation Profiler

Choose **Attenuation Profiler** on the Lab home screen. Use **Simulated examples** to explore a completed comparison or practise the two captures. In a field workspace, choose **Use connected AP**, **Refresh scan** or **Manual readings**. Confirm the BSSID, band and channel before moving. Selection does not force association.

Each accepted side stays in the workspace. Choose **Save or repeat → Save workspace** to keep a new file. After reopening, choose **Lab → Attenuation Profiler → Review** beside the profile. Nothing restarts automatically. These measurements and materials use a separate optional version 1 section in the same `.beacon` file. The WLAN-001 CSV importer and experiment comparisons remain separate.

See the [Attenuation Profiler guide](attenuation.md) for placement diagrams, scan freshness rules, the signed calculation, quality limits and how to share library summaries without sending survey evidence.

## Set up a comparison

1. Choose **New experiment**, one comparison and one band. The short pilot uses one round, 2 seconds of warm-up and 10 seconds measured. The full plan uses five repetitions per scenario, 10 seconds of warm-up and 120 seconds measured.
2. In **Plan → Edit method**, record the hypothesis and success criteria before testing. Beacon asks for both before the first attempt of any kind, including Flow and iPerf3. Record the layout, background activity, wired link capacity in Mbps and how you checked for spare wired capacity. The hypothesis, criteria and band lock after the first attempt. **Duplicate** reuses settings with fresh IDs, no attempts and the same live or simulated status.
3. Edit both APs and the external clients. Give each device a distinct name. Record model, firmware or OS, fixed position, transmit power with units, width, SSID and expected BSSID where available. Use distinct SSIDs or verify BSSID pinning. Type a BSSID with colons, dashes or three groups of four hexadecimal digits separated by dots. For example, `02:aa:00:00:01:0b`, `02-AA-00-00-01-0B` and `02aa.0000.010b` match the same radio. Check that each client belongs to the intended group. Pick a baseline and set timing and order under **Baseline & schedule**. The seed and scenario order reproduce a shuffle or counterbalanced sequence. Each round visits each scenario once.
4. Choose **Save**. Lab is an optional, independently versioned section of the current `.beacon` file. Existing surveys need no conversion. Save a separate copy with the folder menu if you want to keep the original untouched. Workspaces contain unredacted evidence and are limited to 96 MiB. Writes use a temporary file and atomic replacement.
5. Under **Runs**, follow the planned order. **Time a run** starts a monotonic clock after the desktop workspace is saved. Start traffic separately. The passive observer option reads the laptop's current link about every two seconds when available. It makes no active scan or profiling request. Automatic scanning pauses until the run ends, then the previous interval returns. Add timestamped notes for any external scan, interruption or change. If a Mac sleeps during a run, or the computer's clock moves by more than about 3 seconds, the run ends as **interrupted** with a note, because its measured window is no longer reliable. On Windows, a run carries on through sleep. If Beacon's timer stopped for 10 seconds or more, a note says so, and you should check the readings from that time. **Stop and keep** records a shorter window. **Cancel run** retains the attempt outside comparisons.
6. Alternatively, **Enter measured window** records an externally timed run. Enter the actual common start and end excluding warm-up, with seconds and a time zone. Beacon cannot establish when you set the criteria for historical measurements. Record any retrospective plan in the notes.
7. Choose the attempt and use **Observations** to record actual client BSSIDs, uplink and downlink OFDMA use and its evidence source. The laptop's RSSI always belongs to the observer. Link changes are available under **Observer laptop**. **Exclude** requires a reason. **Repeat** gives the same planned repetition a fresh run ID with the current plan. The last completed, included attempt for each repetition contributes to the comparison.
8. Select **Experiments** to switch between saved plans. **Resume** opens the latest experiment in the workspace, or a file picker when the list is empty. Reopening does not resume timers, scanning, traffic or capture. An unfinished attempt becomes **interrupted** in memory. Only its saved checkpoints, notes and observations can be recovered. Inspect it and use **Repeat** for a fresh attempt.

## WLAN-001

Use two independent APs, one wired server with verified headroom and separate client groups A and B. In **New experiment**, choose one station per AP for the pilot and two per AP for a separate four-station experiment. Start at 20 MHz. Run the bands separately, where locally permitted. Keep the traffic, positions, power, widths, clients and other settings fixed within a comparison.

| Scenario | A | B | 5 GHz channels | 2.4 GHz channels |
| --- | --- | --- | --- | --- |
| A alone | Loaded | Off | 36 / off | 1 / off |
| B alone, primary | Off | Loaded | off / 36 | off / 1 |
| B alone, alternate | Off | Loaded | off / 44 | off / 11 |
| B present | Loaded | Idle | 36 / 36 | 1 / 1 |
| Shared | Loaded | Loaded | 36 / 36 | 1 / 1 |
| Separate | Loaded | Loaded | 36 / 44 | 1 / 11 |

Review both B-alone controls for an unusually busy alternate channel before interpreting the comparison. Record any observed background changes. A changed channel number alone cannot establish separation for wide channels.

For the **OFDMA comparison**, use multiple capable active clients per AP. Run shared and separate channels with OFDMA off and on. Keep the same mix in all four cells. Run the small-packet and bulk-transfer profiles separately. For a generation-wide switch choose **Wi-Fi mode comparison**. Leave uplink and downlink use unverified unless you have direct evidence. A setting does not prove scheduling. RF energy alone cannot establish contention, retries or OFDMA use.

## Enter results or import CSV

For each external receiver select **Edit summaries**. Enter a stable source ID per metric, such as the instrument or log identifier. Reuse it across attempts. Enter AP utilisation once per AP. Confirm the measured window only if the summaries cover it in full. Leave unknown values blank.

**Sample CSV** on a completed attempt generates a UTF-8 file for its active clients. In live experiments fill in sources and values. In the simulated example the selected third attempt has a ready-to-import sample. Use **Import CSV** to preview column mappings, units and row errors. Import is all or nothing. Keep raw samples separate from the summary form.

```csv
mode,run_id,client_id,start,end,time,metric,unit,source,value
```

- The run and client IDs must match the saved run snapshot. A CSV may cover several completed runs in the current experiment. The desktop app checks the complete survey against the 96 MiB limit before adding any rows. Include `SIMULATED` for simulated rows. An absent mode column means `LIVE`. Simulated and live results cannot be combined.
- Use either `start` and `end`, or `time` for a point sample. Include seconds, up to three fractional digits and a zone, such as `2026-01-01T12:00:00.000Z`. Times must fall inside the measured window. Beacon normalises them to UTC.
- Supply a source ID for each row. Duplicate client or AP, source, metric and time combinations are rejected. Blank values remain missing. Use non-negative numbers and percentages from 0 to 100. Limits are 8 MiB and 50,000 samples per import.

| Metric | Unit | Meaning |
| --- | --- | --- |
| `receiver` | Mbps | Received payload rate |
| `latency` | ms | Latency reading or manual median |
| `p95` | ms | Reported 95th percentile latency |
| `retry` | % | Reported retry rate |
| `loss` | % | Reported packet loss |
| `utilisation` | % | AP utilisation, associated through the client |

## Read and export

**Compare** shows the per-run, AP and client results, scenario median, minimum to maximum spread, counts and baseline changes. For each metric, Compare uses CSV samples where available and otherwise uses manual summaries. It makes this choice separately for loaded and idle stations in each run. The timeline follows the same rule. For multiple clients, a total requires exactly one receiver value per loaded client with identical start and end times. Missing or ambiguous windows and point times cannot establish a sum. Never add separate runs, AP totals from different windows or sender rates. The run value is the median of the matching window totals. Readings from an AP with no test load have their own rows, marked **not loaded**. They stay out of the other tables unless neither AP is loaded.

Configuration snapshots separate changed settings. Check the conditions and exclusions, latency and loss before interpreting differences. For matching conditions, capacity penalty is **100 × (1 − shared median / separate median)**. The OFDMA difference is the on penalty minus the off penalty in percentage points. Missing data or a zero denominator leaves the relative result unavailable. The results do not establish cause or automatic success.

**Export** writes an audit CSV or local printable HTML for the selected experiment. Audit CSV includes summaries and raw data in distinct record types and is deliberately separate from the import format. Redaction is on by default. It replaces identifiers with aliases and withholds names, SSIDs, BSSIDs, addresses and free text, including notes and reasons. Each alias means the same item throughout the file. Both redacted formats retain UTC times and measurements. The CSV fields `start`, `end` and `time` refer to UTC instants. Flow interval and probe offsets are elapsed seconds. Compare receiver goodput in decimal Mbps over the same window and direction. Review exports before sharing. The source workspace remains unredacted.

## Five-minute smoke test

1. Start with `--lab`. Create a pilot, edit its criteria and save a temporary workspace.
2. Start a timed run, add a note and cancel. Check it stays outside comparisons. Repeat and let the timer finish.
3. Choose **Experiments → Load simulated example**. Check **SIMULATED**, 170 Mbps shared, 200 Mbps separate and a 15% penalty.
4. Select **Runs → Sample CSV**, then **Import CSV**. Confirm 80 and 90 Mbps in the preview, import, then try the same file again. Expect duplicate rows and no second import.
5. Export redacted CSV and HTML. Check the simulation labels, reopen the workspace and confirm no automatic activity. Open a previous survey and check its measurements and plans.

# Attenuation Profiler

Use **Lab → Attenuation Profiler** to estimate the change in received Wi-Fi signal across a wall, closed door, deck or other obstruction. Each result belongs to a specific transmitter, receiver, path and band. A laptop measures the combined effect of that path. It cannot isolate a calibrated material property.

The Profiler runs locally on an ordinary laptop. You can use a third-party access point (AP), enter external measurements or run the examples offline. No controller, PiNT Flow service, internet connection or spectrum receiver is required.

## Try it without a radio

From the [Beacon source environment](../README.md#run-from-source), run `python app.py --lab`. This skips the usual live map scan, Wi-Fi permission request and launch update check. The normal app launch still opens the live map.

1. In **Lab**, choose **Simulated examples**. Choose **View** beside **Concrete wall**. The reference median is −47 dBm, the obstructed median is −65 dBm and the observed loss is 18 dB.
2. Choose **Other examples**. Inspect the unstable trace, BSSID change, disappearing signal and stronger signal. The other examples cover a light partition, steel bulkhead, fire door and separate decks.
3. Choose **Practise** to run both timed captures. Try **Extend +15 s**, **Cancel**, **Retry** and **Accept capture**. A practice run uses scripted observations. Changing the construction text does not calculate a new RF prediction.
4. The [offline preview](../README.md#build-and-verify) also works. Open **Lab** first. In a demo survey select **Attenuation Profiler**, choose a simulated radio and try the existing floor plan and pins.

Viewing a teaching case, or excluding one of its pairs, leaves the workspace unchanged. Accepted practice captures and explicitly kept examples are marked **SIMULATED** in the workspace, on screen and in profile exports. They cannot be linked to field materials. Use a normal field workspace for manual readings and the material library.

## Select the radio and source

The SSID is a network name. Several transmitters can share it. The BSSID identifies the radio observation that Beacon will follow. Check the timestamp on a saved snapshot before relying on it. Use the network selector to group radios by SSID, filter by band or search by SSID, BSSID, channel or available vendor. As on the Frequency Map, widths can come from advertised settings and a centre frequency can be inferred from the channel plan. Neither establishes the instantaneous occupied bandwidth.

| Source | When to use it | What the evidence supports |
| --- | --- | --- |
| **Use connected AP** | Prefer this for frequent readings when associated. | Beacon queries the native current link at roughly one-second intervals. The OS can smooth or reuse driver data. Hardware update times are unknown. The rating cannot exceed Fair. |
| **Refresh scan → Use scan** | Observe a specific BSSID without joining it. | Each poll requests an active scan, at least five seconds apart within a capture. Scans can be slow, cached, restricted or disruptive. A longer capture may help. |
| **Manual readings** | Use a separate receiver or a laptop without access to Wi-Fi details. | Enter the BSSID, band, channel if known and instrument. Supply genuine negative dBm values separately for each side. Spaces, commas and new lines separate readings. Entry time is recorded. Device timing, source identity and freshness must be verified by the operator. |

Opening the Profiler does not ask for Wi-Fi access. Explicit live actions can require Location Services for PiNT Beacon Radio on macOS or location and desktop app access on Windows. Signal-quality percentages are never converted to dBm. If an adapter withholds the BSSID, band or channel, use another suitable source.

### What counts as a reading

- Selection locks the BSSID, band, channel, source and reported adapter for the pair. It cannot stop the OS from roaming. The connected path checks association around the signal query. Windows also rejects ambiguous multi-link readings. Changes between polls may go undetected.
- The channel width is not locked. Beacon compares the most common reported width among accepted readings on each side. A change can affect the signal level, so the loss carries a warning if those widths differ. A tie on either side shows **Mixed** and also triggers a warning. Both cases cap stability at Poor and keep an otherwise usable loss in the median. A missing width appears as a dash and does not by itself trigger a warning.
- A scan matches only the selected BSSID. The same SSID on another radio does not qualify. When Windows provides a usable host receive timestamp, Beacon checks that it falls within the scan and measurement window and uses the original timestamp as the observation identifier. Two independently timed readings of −55 dBm both count. Repeated identifiers and known cached observations do not.
- CoreWLAN does not supply a receive timestamp for each scanned BSSID. For an untimed active scan, Beacon keeps each distinct RSSI level once per capture. Repeated levels remain visible as rejections. This can suppress genuine repeats and bias the median. If untimed levels overlap across A and B, Beacon cannot rule out cache reuse and withholds the estimate. A final cached scan also prevents a result. Prefer the connected link or an external instrument in either case.
- A missing RSSI is a rejected observation. If the selected radio disappears, Beacon records that it was no longer observed and gives no exact loss. A disappearing AP might also reflect scanning restrictions, a channel change or a receiver limit. No assumed detection threshold or signal floor is used.

## Place the laptop

Keep the AP fixed. Mark each laptop position, receiver height, screen angle and heading. Keep the same adapter, power settings and orientation. Keep your body out of the direct path. Avoid open doors, windows, stairwells and other paths around the obstruction unless those are the subject of the test. Verify that transmit power, channel, channel width and AP settings stay unchanged where you can. Leave unknown values blank.

### Opposite sides

```text
Top view          AP-facing side       Far side
AP  ───────────────────── A   │wall│   B
                              │    │
```

Take A close to the AP-facing surface. Move directly to B, as close as practical to the opposite surface, at the same height. Minimise extra path length and keep the path near perpendicular. For a partition or bulkhead, repeat towards the left, centre and right, recording any framing, glazing or openings.

### Open vs closed

```text
Top view                 Door open
                         └──────
A    AP  ───────────────────────────  Receiver
B    AP  ────────────────│──────────  Receiver
                         Door closed
```

Keep the laptop and AP on their marks. Take A with the door, hatch or shutter open and B with it closed. Keeping both endpoints fixed reduces changes in distance and antenna angle. The moving panel can still change reflected paths.

### Between levels

```text
Side view      AP  ──────────── A       Upper deck
                                ⋮
               ═════════════════════════ Floor or deck
                                ⋮
                                B       Lower deck
```

Take A on the AP side and B on the opposite level as nearly aligned vertically as practical. Either direction is possible. Record the floor or deck names, vertical separation, horizontal offset, mounting position, receiver height and construction. Changing elevation can put the receiver in a different part of the AP antenna pattern. Longer paths, reflections and signals arriving via stairs or shafts can dominate the result.

## Field procedure

1. Choose the source and radio. Give the measurement a name and record the location, obstruction category, material, thickness in millimetres and method. Describe the construction, AP position, distance and any assumptions. Use a separate profile for a materially different construction. What you type stays while you look at other pages. It joins the workspace when you accept the first capture.
2. Name the position, for example **Centre panel**. If Survey has drawings, expand **Link positions to survey plans and pins**. Select a plan for A and B, then click the drawing or choose an existing pin for each. The results join points on one drawing or show the two plans alongside one another. Coordinates are snapshots. Survey pins are unchanged. Plans are optional.
3. Start with 3 seconds to settle and 15 seconds per side. Choose 10, 15, 30 or 60 seconds, or enter 1 to 600 seconds. The settling time can be 0 to 60 seconds. Plan 1 to 50 pairs on this band. Each new pair needs an explicit start so you can move safely between positions.
4. Choose **Prepare reference**. At A, choose **Start capture** or press Space with focus outside controls. Hold still. Settling and movement between positions are excluded. A monotonic timer measures each window. Use **Extend +15 s** while stationary, up to 900 seconds in total. Elapsed time alone guarantees no particular sample count.
5. Check the trace, valid count, freshness, missing observations and variability. **Cancel** or Esc ends the trial. **Retry +15 s** starts preparation for a new, longer window. **Accept capture** keeps the evidence. **Keep as unusable** preserves a failed attempt for review. If that side already has a usable capture, it stays in use and the failed attempt goes into history. A retry before acceptance discards the trial.
6. Move to B only after taking A. Check the reference median shown on screen. Repeat the procedure. For manual entry, use **Check readings** and accept each side. Use the same instrument at both positions.
7. Review the result. Use **Repeat A** or **Repeat B** to replace just one side. Accepting a replacement moves the earlier capture into history. A failed retake never replaces a usable capture. If you no longer trust the earlier one, exclude the pair. For a new independent pair, choose **Repeat measurement** or **Add position**. A retake after conditions have changed may require a completely new pair.
8. Choose **Save or repeat → Save workspace**. Once a desktop workspace has a file, accepted changes use Beacon's normal automatic save. Keep a backup before a long survey. Unaccepted trials and timers are not saved. If the computer sleeps, the app is interrupted, access is lost or the radio changes, check the warning and repeat. Wait for any outstanding native request to finish.

**Example survey.** Measure a steel partition at the centre, towards an edge and near a hatch. Repeat each pair with the same orientation. If only the hatch position gives a much lower loss, check the opening and repeat with the hatch closed before treating it as representative. Record the reason for any exclusion.

**Optional portable AP.** PiNT Hardware's existing management hotspot can serve as a reference. Confirm the band, channel and BSSID that the laptop actually sees. Keep the hotspot fixed and repeat the same clear and obstructed paths used for a third-party AP. Check each band independently. Do not assume calibrated power, antenna characteristics or multi-band support. No changes to PiNT Hardware are needed.

## Interpret the result

**dBm** expresses a power level relative to 1 milliwatt. On the same receiver, −47 dBm is stronger than −65 dBm. **dB** expresses a ratio. Subtracting the two logarithmic power levels gives a signed difference in dB.

```text
Observed loss = median(A) − median(B)
              = −47 dBm − (−65 dBm)
              = 18 dB
```

The median reduces the influence of brief outliers. A reference of −61 dBm and an obstructed reading of −57 dBm give **−4 dB**. Keep the sign. Reflected paths can reinforce each other at B or cancel at A. Check movement, body shadowing, transmit power and antenna angles. Repeat at a nearby point and try the original point again.

The comparison shows the sample count, minimum, maximum, arithmetic mean of dBm values, median, sample standard deviation (SD, divisor `n − 1`) and interquartile range (IQR). Quartiles use linear interpolation at ranks `(n − 1) × p` in the sorted series, starting at zero. SD needs at least two readings. The interval is the span from the first to last accepted observation divided by `n − 1`. Beacon uses ordered receive timestamps when available, otherwise elapsed time at receipt. Manual graphs use reading order and have no measured cadence.

### Optional distance correction

Under **Advanced**, enter the actual three-dimensional AP-to-receiver distances in metres. Both must be positive and finite. Enable the correction only if the geometry warrants it. For A at 2 m and B at 4 m, the free-space change is about 6.02 dB.

```text
Distance loss difference = 20 × log₁₀(dB / dA)
Adjusted estimate        = observed loss − distance loss difference
                         = 18.00 − 6.02 = 11.98 dB
```

Here `dA` and `dB` stand for distances. The unit on the result is decibels. The calculation assumes free-space spreading. It cannot correct for diffraction, indoor multipath, changing antenna patterns or power control. The original observations, distances, correction and both estimates remain available. A shorter path to B gives a negative correction.

### Stability and exclusions

The weakest applicable rule sets the rating. These thresholds are engineering heuristics for repeatability. They do not quantify absolute accuracy or give a confidence percentage. Loss magnitude itself has no pass or fail threshold.

| Factor | Good | Fair at best | Poor at best |
| --- | --- | --- | --- |
| Readings per side, using the smaller count | 10 or more | 5 to 9 | 2 to 4 |
| Larger sample SD | Up to 2 dB | Above 2 to 5 dB | Above 5 dB |
| Larger missing or rejected fraction | Up to 10% | Above 10% to 25% | Above 25% |
| Source | Fresh timed observations | Connected or manual | Untimed scans |
| Reported channel width | Same on both sides, or unknown | | Different on each side or mixed on either side |
| Range of included paired losses | Up to 3 dB | Above 3 to 6 dB | Above 6 dB |

A radio request still pending at the deadline counts as missed. No late reply enters the measurement. A single pair cannot establish repetition agreement. A stable but misaligned measurement can still be misleading.

- **Inconclusive** applies when either side has fewer than two valid readings, when an untimed scan level appears on both sides or when the last scan only found cached data. With a single reading on one side, a descriptive difference may be visible. It stays out of medians.
- **Invalid** applies to changed or missing identity, band, channel, adapter or source, lost association, cancellation and interruption. No loss is calculated for an invalid comparison. The app can only detect what the OS reports.
- **Exclude** requires a reason. A pair remains visible with its data and can be restored. Only usable, included pairs contribute. Select the numbered position to inspect both captures, warnings and previous attempts.

For each band Beacon takes the **median of paired losses**, giving each valid pair one vote regardless of sample count. For example, 12, 18 and 19 dB give an overall 18 dB with a spread of 7 dB. Investigate the spread before using the median. Adjusted results form a separate series using only included pairs with compensation enabled.

### Compare bands

Choose **Measure another band** and identify the BSSID explicitly on 2.4, 5 or 6 GHz. Keep the same positions and receiver. Record co-location only when you can establish it. Similar addresses or a shared network name are insufficient. Note different AP mounting, power or geometry. The comparison chart shows signed observed medians. Unmeasured, unavailable in the current scan, excluded and invalid bands have no inferred value. An unavailable band in a snapshot says nothing conclusive about radio capability.

## Keep and share materials

Choose **Save to material library** from a field profile. Create a new entry or explicitly choose one with matching construction, thickness and conditions. Two entries can have the same name. The library links to all included pairs in each chosen profile. Check the method and geometry before combining results. Mixed radios or settings cap the library rating at Fair and mixed sources cap it at Poor.

Open **Material library** to search, filter by category or band, sort, edit and compare selected entries. Expand **Details and evidence** to inspect, open or unlink profiles. **Duplicate** copies the description and construction into a separate entry without copying measurements. Confirming deletion removes the entry and any imported summaries it owns. Original profiles remain in the workspace.

| Output | What to use it for |
| --- | --- |
| **Export results → Summary CSV** | Audit one row per pair, with per-side statistics and channel widths, observed and adjusted estimates, quality reasons and band summaries. |
| **Raw CSV** | Reconstruct the readings, relative times, channel widths, freshness, rejection state and retained attempts. Match the pair number and condition to the summary. Use the current accepted readings only. |
| **Printable HTML** | Open locally in a browser and choose Print or Save as PDF. Check paper size and preview before sharing. |
| **Material summary CSV** | Copy observed dB values per measured band into the appropriate design-tool fields by hand. This is a reference table. There is no native Ekahau project interchange. |
| **Portable JSON** | Transfer selected material descriptions and summaries between workspaces by explicit export and import. |

In the summary CSV, `width_MHz` and `centre_MHz` describe the target at selection. `reference_width_MHz` and `obstructed_width_MHz` describe the captures. These numeric fields stay blank for unknown or mixed widths. Check `assessment` for warnings and `sample_width_MHz` in the raw CSV for individual readings.

Redaction is on by default. Profile reports alias radio, network and adapter identities and withhold dates, timestamps, places, names and free text. Durations and measurements remain. To retain measurement timestamps and notes for internal audit, use an unredacted export. Redacted material exports replace names and omit free-text construction details. Review every file before sharing, especially if an identifying name was typed into a description.

In the destination workspace choose **Material library → Import JSON**, inspect the preview and confirm. Imports get new IDs. The portable format omits project links, raw readings, network identifiers, location fields and general notes. Imported measurements are unverified summaries and stay separate from local estimates. No entries merge automatically. Files are limited to 8 MiB, 2,000 materials per workspace and 300 imported summaries per entry.

Keep the original `.beacon` for complete evidence. The optional version 1 `attenuation` section holds profiles, targets, geometry, paired captures, earlier and failed attempts, summaries and material links. Beacon recalculates from the recorded readings. Legacy surveys need no conversion. Beacon 0.8.1 and earlier cannot open a file with captures that include a channel width. The unencrypted workspace is limited to 96 MiB and saved by atomic replacement. A redacted report does not redact the source file.

## Physical validation checklist

Run the following separately on **Apple Silicon macOS** and **Windows 11 x64**. Record the OS build, adapter and driver, AP settings, location, test time and observed limitations. Use an authorised test network. Fixtures cannot establish the behaviour of a physical receiver.

- [ ] Start with `--lab` and verify no radio access. Try a simulated example and a manual pair with access denied. Then explicitly refresh with permission denied and granted. Check Location Services on Mac and desktop location access on Windows.
- [ ] Check the selected BSSID, band, primary channel, width, centre and RSSI against an independent observation. Repeat on each genuinely supported band. Check an unassociated radio and two radios sharing an SSID.
- [ ] Hold the laptop still, extend and cancel a capture. Compare counts and actual cadence with the raw CSV. Check untimed scans on Mac and Windows receive timestamps or their absence. Verify the prior map refresh interval returns.
- [ ] Roam, change channel, switch Wi-Fi off, remove access, sleep and resume, then lose sight of the target. Confirm warnings, no spurious attenuation and no late readings in the next trial. Where available, check a Windows multi-link association.
- [ ] Change the AP's channel width between A and B. Check both reported widths, the warning and the exports. Repeat with a fixed width and check that there is no warning.
- [ ] Measure an open and closed door at a fixed position. Repeat across a partition and between levels. Check signed losses, optional correction, spread and exclusions against a separate calculation.
- [ ] Save with plan links, reopen on the other platform and compare samples, attempts, links and medians. Review CSV and printed HTML for redaction. Import the portable library into a separate project and check that no field identifiers came across.

# Walk a floor plan

Use **Survey → Walk** to see how this laptop's associated Wi-Fi link changes along a route. Use **Stationary** when you need a timed average at one spot.

## Try the example offline

1. Launch with `--demo`, choose **Load demo** from Survey files, or open the offline preview. Choose **Survey → Walk**. Meridian House has a simulated walk on Level 1.
2. Follow the numbered squares. The first tap is at 0 seconds, the corner at 10 seconds and the last at 30 seconds. Select a dot or use **Previous**, **Next** and the timeline.
3. At **5 s** the reading sits halfway across the first leg at 41.25% across and 44% down. At **20 s** it sits halfway down the second leg at 67.5% across and 63% down. No reading cuts across the corner.
4. Switch between **RSSI** and **SNR**. Find the operator's dropout mark at 14.5 s and the observed AP change at 18 s. They are independent observations. Choose **Start walk** to practise on the same plan. The example stays in the walk selector.

## Record on site

1. Start a live survey, check Wi-Fi permissions and import the floor plan. **Save** the workspace before setting off to enable automatic checkpoints. If you want to avoid the normal Frequency map startup scan, launch with `--lab` and choose **Survey**.
2. Choose **Walk**, select the floor and press **Start walk**. Sampling starts when you tap or click your starting position. The strip above the plan shows recording state, elapsed minutes and seconds, sample count and the last reported signal. A pending count means readings are waiting for another position.
3. **Tap at every turn** and whenever your pace changes. Tap the same spot again after standing still. Drag to pan, scroll, zoom or choose **Fit**. **Undo last position** removes a tap in this segment and keeps the readings. **Mark dropout** timestamps what you experienced, even while a radio query is pending.
4. **Pause** ends a segment. Choose **Resume** and tap a fresh starting position before sampling restarts. A sleep or long page interruption can pause automatically. Finish this walk before choosing another floor. Start a separate walk there.
5. Choose **Finish**. While the strip still says Recording, tap your final position or choose **Finish unplaced**. The latter keeps all completed readings after the last tap without assigning coordinates. Finishing while paused leaves the tail unplaced. Check that the unsaved asterisk clears before closing.

The recorder requests the current association about once per second, one query at a time. It starts no scan, speed test, Flow traffic or listener. A scan already in progress can delay the first reading. Late replies from a closed segment are discarded. Elapsed time uses the same monotonic clock for taps and replies and includes pauses. UTC times can reflect system clock changes. Radio time is the collector's completion time when available. Neither timestamp establishes when a frame was received.

## Inspect the route

Select a walk on its floor. Numbered squares show taps. Dots between them are estimated by elapsed time, assuming constant speed in a straight line. The coloured line follows those legs only. A dashed leg has no interior readings. Select a tap and choose **Correct position**, then tap where it should have been. The original tap time and radio readings stay intact.

- Choose **RSSI** or **SNR** to apply the survey target to individual readings. **Edit targets** also changes the thresholds used by stationary checks. Missing fields stay blank in the CSV. Some adapters never report noise or SNR.
- A cross indicates a reported disconnection. A gap symbol flags missing evidence at a route boundary. An unavailable query or more than 2.5 seconds between readings can break a leg. Beacon leaves estimates off that leg. The timeline retains each observation and any unplaced tail.
- A diamond marks a change between consecutive known connected BSSIDs. A missing, invalid or cached address, a disconnection or a link warning breaks the comparison. The same rule applies to stationary samples and reports. Original readings stay available for review.
- A triangle is an operator mark. Check nearby events and connection details on the timeline. Neither symbol alone establishes roam duration or the cause of an interruption. The route says nothing about unvisited areas.

## Save and share

The desktop app checks space before starting. A saved workspace checkpoints about every 15 seconds during recording, on pause and at finish. If you pause during a slow save, Beacon waits for that write and then saves the latest marks and pause together. Check the save status before closing. A crash can lose changes since the last successful save.

Reopened checkpoints show **Interrupted** and stay idle. If another editor changes the file, **Save As** keeps your draft in a copy. Finish before using **Reopen**, which discards unsaved edits after confirmation.

A walk is limited to two hours. A workspace holds up to 64 walks, 256 segments, 3,000 taps and dropout marks combined and 18,000 readings. Recording finishes automatically near the 96 MiB file limit or at a capture limit. Save and start another survey if needed. Beacon keeps any plan referenced by a walk. Older surveys open without conversion. Use 0.8.9 or later to inspect walks.

**Walk CSV** exports all walks with UTC and elapsed times, source, segment, state, rates, available identifiers and events. Coordinates run from 0 to 1 from the top left. Tap columns include positions at the exact tap time. Only interpolated positions use the estimate columns. Unplaced rows have neither. The pins and scans CSV and Excel remain separate.

**Observed AP change** shows **Yes** only when two consecutive reliable connected readings in the same segment have different BSSIDs. A blank covers both an unchanged radio and an unavailable comparison. Select the reading in the walk timeline to see which applies. Gaps, pauses, missing or invalid BSSIDs, cached readings, link warnings and disconnections break the comparison. If the AP is different after a break in the same segment, it changed at some point, but there is no way to say how often. The timeline shows **Changed during a break**, and the walk summary and handover report it without a count. The handover counts reliable comparisons and shows positions as percentages.

**Time (UTC)** records the event. **Radio time (UTC)** comes from the connection query. **Elapsed (ms)** measures time since the walk started. The export converts known offsets to UTC and keeps unverified text unchanged. The suggested filename identifies the exporter. Keep the original survey private.

**Review → Handover** includes floor names, relative positions, target counts, event times and interruptions. It omits plan images and raw radio identifiers from the walk summary. Review the file, notes and network identifiers before sharing. A .beacon file contains the raw evidence.

## Physical checks still needed

Repeat a marked L on a Mac with CoreWLAN and a Windows 11 laptop with a physical Wi-Fi adapter. Compare timestamps and the route with a second observer's notes. Check permissions granted and withheld, actual query cadence, channel and rate reporting, an AP transition, a known disconnection, sleep and resume. Try trackpad, mouse and Windows touch where available. Reopen after a long walk and compare the CSV and handover with the saved evidence. Check shared-folder conflicts with disposable survey copies.

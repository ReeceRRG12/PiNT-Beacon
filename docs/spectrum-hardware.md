# Experimental ESP32-C5 USB receiver

**Early physical testing only.** Beacon has connected to and recorded from one board, on an Apple Silicon Mac and in a Windows 11 virtual machine on that Mac. A physical Windows PC and the checks at the end of this page are still pending. Beacon targets one Seeed Studio XIAO ESP32-C5 running stock ESPARGOS ESP-SDR burst firmware over its native USB-C connection. Beacon receives snapshots only. It never flashes the board or enables transmission. Training and replay work without a board.

## Protocol reference

The command and decoder fixtures follow ESPARGOS/esp-sdr commit [`3ab3b65bb62f2d9427ee33c2c3b627427e729294`](https://github.com/ESPARGOS/esp-sdr/tree/3ab3b65bb62f2d9427ee33c2c3b627427e729294). See the pinned [serial protocol](https://github.com/ESPARGOS/esp-sdr/blob/3ab3b65bb62f2d9427ee33c2c3b627427e729294/docs/protocol.md), [spectrum profiles and encoding](https://github.com/ESPARGOS/esp-sdr/blob/3ab3b65bb62f2d9427ee33c2c3b627427e729294/docs/spectrum.md) and [C5 target](https://github.com/ESPARGOS/esp-sdr/blob/3ab3b65bb62f2d9427ee33c2c3b627427e729294/main/targets/esp32c5/chip.h). The automated tests use constructed replies and binary packets. The one board tested so far reported this same revision. Record the revision each board reports, including any `-dirty` suffix or `unknown`.

The desktop uses pySerial 3.5 under the [three-clause BSD licence](../THIRD_PARTY_NOTICES.txt). The host requests 2,000,000 baud, 8 data bits, no parity, one stop bit, no flow control and DTR/RTS deasserted. On macOS it lowers RTS before DTR, because the opposite order resets the chip. Opening the port did not reset the board in the Windows virtual machine. Read and write timeouts are 80 ms and 500 ms respectively. This serial setting does not establish the FFT cadence.

## Connect and capture

1. Start Beacon with `--lab` to skip the normal Wi-Fi scan. Use the [launch command for your copy](spectrum.md#launch-training) with `--lab` in place of `--training`, which stays offline and refuses the receiver. Connect one prepared board directly with a USB-C data cable.
2. Choose **Spectrum → USB receiver → List USB ports**. Listing filters for `303A:1001` without opening ports. Other Espressif devices share this ID. Confirm which entry appears when you connect your board. Select only your receiver and choose **Connect and identify**. Opening a port can reset the board.
3. Beacon synchronises the serial session, retrying for about two seconds in case the board is still starting. It then checks the C5 protocol 6 identity, USB transport, firmware revision, limits and spectrum capabilities before changing receiver settings. Record the displayed revision, FFT choices and gain range. Use **Disconnect** to leave without recording. Looking at **History** leaves the receiver connected. Opening a recording disconnects it.
4. Pick one 2.4 or 5 GHz channel and an advertised FFT size. Use a fixed manual gain index for comparisons. Record the antenna and position. Choose **Start and record**, then **Stop recording**. Recording stops at its size limit, which the default reaches in [about 20 to 30 seconds](#recording-length). For longer, first raise **Recording** under **Display settings**. To retune or change gain, reconnect and make a separate recording. Live captures cannot seek.
5. Use **History → Save copy** for a local `.spectrum` file. Open it with the board unplugged. Verify the **Recorded · Physical USB** label. Keep recordings private because they can include device identifiers and location notes.

For a timed [Lab](lab.md) run, select and save a live experiment before opening Spectrum. Select a matching band and run slot during USB setup. Supply authorised traffic separately. Record the host timing uncertainty and keep external clocks unaligned unless independently verified. On replay, a single client reading stays beside the spectrum until the next one and shows its time. On the run's own timeline, the spectrum reading is the highest level in the column under the cursor, with the number of snapshots it covers. Only columns with no snapshot are shaded.

## Interpret the data

Beacon selects advertised on-chip mean FFT snapshots at 20 MS/s with 256, 512, 1024 or 2048 bins. It requests a 20 MHz analogue bandwidth only when advertised. Before each capture it also returns the digital filter to automatic when the board supports it, because another client can leave a fixed setting behind. The displayed 20 MHz span is nominal. Verify usable bandwidth, edge attenuation and centre-frequency DC suppression on each board. After shifting the FFT halves, bin `i` is at `centre − 10 + i × 20 / bins` MHz, starting at zero.

Power is `(code − 255) / 2` dB relative to the quantiser ceiling. Code 0 is the floor and 255 is the ceiling. Neither extreme resolves levels beyond the scale. Gain indices are device settings. These readings do not establish calibrated dBm, emitter identity, airtime or OFDMA use.

Offsets use the firmware sample clock from capture start. A non-zero first index leaves a leading gap. The decoder checks SPC1 framing, sequence, bounds and CRC32. Known holes between snapshots occupy elapsed time. On the one board measured, snapshots covered about 2% of the time at every FFT size, so short bursts may disappear entirely. Missing coverage within a batch has unknown timing. Check invalid records and drop flags alongside the waterfall. The number of invalid records is saved with the recording and shows when you replay it.

The [average](spectrum.md#controls-and-interpretation) covers half a second unless you change it. On that board, connected to a Mac, this was about 806 snapshots at 256 bins and 100 at 2048. The gaps between them were 0.5 to 6.5 ms, and the average carries on across those. It starts again after a gap of 20 ms or more, which can happen when the computer falls behind. It is a mean of the small part of the time that was sampled, so it does not measure airtime.

Hardware AGC changes the gain as it goes, and Beacon does not correct levels for it. On that board the gain differed between one snapshot and the next 21 to 57% of the time. With AGC, the average, peak hold and each waterfall row combine levels taken at different gains. Use a manual gain index to compare levels.

## Recording length

The board sends a snapshot whenever its USB output is free, and offers no command to slow it down. These figures come from one board on an Apple Silicon Mac on 22 December 2026, rounded down to whole seconds. Both times at 256 bins and the default at 2048 were recorded in full. The others are calculated from shorter captures.

| FFT bins | Snapshots per second | 16 MiB, default | 32 MiB, maximum |
| --- | --- | --- | --- |
| 256 | 1,612 | 20 s | 41 s |
| 512 | 811 | 24 s | 48 s |
| 1024 | 409 | 26 s | 52 s |
| 2048 | 200 | 29 s | 58 s |

Expect less when quality flags change often. With every flag forced to change on every snapshot, 16 MiB at 256 bins held 15 seconds. Beacon keeps every snapshot and gap, and never thins a recording to make it last.

You can use another app or minimise Beacon while it records. On a Mac, Beacon asks macOS to keep it running at full speed until the capture ends. Windows was checked with the same board in a virtual machine on an Apple Silicon Mac. It received 5 to 21% fewer snapshots there, so recordings lasted longer. A physical Windows PC has not been tested.

While you record, the waterfall holds about the last 1.3 seconds at these rates, and anything older reads **No longer shown**. Stop and choose **Replay last** to see [the whole recording at once](spectrum.md#controls-and-interpretation). Recordings from 0.7.2 and earlier still open, but those versions cannot open new USB recordings.

## Troubleshooting

- **No port or access denied.** Check the cable, OS device list, port access and pySerial dependency. Avoid probing unrelated ports.
- **Busy or stale session.** Close other serial clients, wait five seconds, refresh the list and select the board again.
- **Unexpected identity or missing profile.** Check the installed firmware and native USB interface against the pinned references. Save the error. Beacon rejects incompatible settings.
- **Timeout, unplug or full reader queue.** Inspect History for complete observations before the interruption. Reconnect explicitly. A full queue means the computer fell about five seconds behind. A timeout can mean it stood still, because the board ends a capture itself if nothing reads it for three seconds. This happened twice in a virtual machine on an overloaded Mac. Close other work before you repeat it. A recording size limit stops capture and a full history blocks new recordings. Review the limits under **Display settings** before repeating.

## Board-arrival checks

Run A through D on Apple Silicon macOS first, then Windows 11 x64. Repeat with the second board separately, keeping the position, antenna, traffic pattern and settings fixed. Use only authorised lab traffic.

- **A. Identification and mapping.** Check enumeration, exclusive access, identity, hardware AGC and manual indices. Record FFT sizes and analogue setting. With a known reference if available, check peaks on both sides of centre, near DC and near both edges. Record frequency error, usable span, frame intervals and drops.
- **B. Capture.** Set **Recording** to 32 MiB first. At 256 bins the default can fill before 20 seconds. On channels 6 and 36 where permitted, aim for five seconds of quiet, ten of known activity and five of recovery. Record actual durations if the size limit intervenes. While it records, point at the waterfall and check that you get a level and a number of snapshots. Choose **Replay last** and check that all three parts show in the waterfall. Repeat at another gain. Save separate files with channel and gain in each name.
- **C. Replay.** Reopen every file paused. Compare receiver ID, settings, timestamps, peaks and gaps against the capture. Click a burst in the waterfall and check the time and level of the snapshot it opens. Play the recording and check that the top chart keeps its solid line, and that the key shows an average over about half a second. Compare timing and repeatability with an independent reference where available. Record disagreements or missing reference evidence.
- **D. Recovery.** Stop normally, then unplug during a fresh capture. Check interruption handling, explicit reconnection, absence of stale frames and clean application shutdown. Confirm the port can be opened again.

Use local aliases A and B below. Replace them with distinct local board IDs and add OS builds, actual firmware revisions and evidence paths. If USB serial numbers are absent, Beacon assigns session IDs, so retain the board mapping separately.

| Platform | Board ID | Firmware | Expected behaviour | Actual result | Evidence | Status |
| --- | --- | --- | --- | --- | --- | --- |
| macOS arm64 | A | Unknown | A. Identity, gain, mapping and cadence verified | | | Pending hardware |
| macOS arm64 | A | Unknown | B. Both bands and settings recorded | | | Pending hardware |
| macOS arm64 | A | Unknown | C. Replay preserves observations | | | Pending hardware |
| macOS arm64 | A | Unknown | D. Stop, unplug, reconnect and exit cleanly | | | Pending hardware |
| macOS arm64 | B | Unknown | A. Distinct identity, gain, mapping and cadence verified | | | Pending hardware |
| macOS arm64 | B | Unknown | B. Matched captures on both bands | | | Pending hardware |
| macOS arm64 | B | Unknown | C. Replay preserves observations, compare with A | | | Pending hardware |
| macOS arm64 | B | Unknown | D. Stop, unplug, reconnect and exit cleanly | | | Pending hardware |
| Windows 11 x64 | A | Unknown | A. Identity, gain, mapping and cadence verified | | | Pending hardware |
| Windows 11 x64 | A | Unknown | B. Both bands and settings recorded | | | Pending hardware |
| Windows 11 x64 | A | Unknown | C. Replay preserves observations | | | Pending hardware |
| Windows 11 x64 | A | Unknown | D. Stop, unplug, reconnect and exit cleanly | | | Pending hardware |
| Windows 11 x64 | B | Unknown | A. Distinct identity, gain, mapping and cadence verified | | | Pending hardware |
| Windows 11 x64 | B | Unknown | B. Matched captures on both bands | | | Pending hardware |
| Windows 11 x64 | B | Unknown | C. Replay preserves observations, compare with A | | | Pending hardware |
| Windows 11 x64 | B | Unknown | D. Stop, unplug, reconnect and exit cleanly | | | Pending hardware |

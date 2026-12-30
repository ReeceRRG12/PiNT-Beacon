# Spectrum and Training

Start with **Play**. The simulated receiver is selected and paused at the start of a 30-second reference. The chart, cursor, recording and replay use the same analyser as USB snapshots. No receiver, location access, network, controller or iPerf installation is needed. **SIMULATED • TRAINING** stays on simulated plots, including recorded sessions.

## Launch Training

Follow the [installation guide](../README.md#install). Save open work before switching versions. For a scan-free session use the command for your copy of the app. On Windows, open PowerShell in the folder containing the executable.

| Platform | Command |
| --- | --- |
| Apple Silicon Mac, installed in Applications | `open -n "/Applications/PiNT Beacon.app" --args --training` |
| Windows 11, standalone EXE | `.\PiNT-Beacon-0.9.2-Windows-AMD64.exe --training` |
| Windows 11, extracted ZIP | `& ".\PiNT Beacon.exe" --training` |
| Mac, from source | `.venv/bin/python app.py --training` |
| Windows, from source | `.\.venv\Scripts\python.exe app.py --training` |

The `--training` launch stays offline across tabs. Choose **Lab → Flow Training** for the [four-station walkthrough](flow.md#five-minutes-offline). For live measurements or the USB receiver, reopen Beacon normally.

A normal launch opens the live map and can request Wi-Fi access. Use **Spectrum** from any page or **WLAN-001 Training** from Lab. Entering Spectrum leaves automatic scans on Manual. Cancel the prompt to keep an active Lab run going, or explicitly stop and save first. End a recording before changing exercises. A stopped device never restarts on opening evidence.

## Five-minute check

1. **First minute**. Press **Play**. At 5 s find a peak at 2439.5 MHz. At 10 s the solid line drops 15 dB while the dashed peak stays at −40 dBFS. At 15 s the peak moves left to 2434.5 MHz. At 20–22 s look for hatching and **No sample**. A wide burst follows, then the floor returns at 27 s. Pause, explore the waterfall with the pointer, then clear peak hold.
2. **Second minute**. Choose **Blind challenge** and **Play**. Pick an observed pattern, consider the cause and type a discriminating test. **Submit** gives feedback. **Reveal** skips the answer. “Insufficient evidence” is useful when several emitters could produce the same picture. Use **Developer test** to return to the reference.
3. **Third minute**. Select **Record**. This restarts from zero and writes the observations to local History. Let it finish. Select **Save recording** to copy the trace outside History. Close the app.
4. **Fourth minute**. Launch with `--training`, select **Open** and choose the `.spectrum` file. Check the simulated and recorded markings. It opens paused. Play at 4×, step through a gap, and seek back to 3 s. The future held tones should have disappeared. Use **Export** for CSV or printable HTML.
5. **Fifth minute**. Select **WLAN-001** and **Both · shared**. Compare A1 and B1 at 8 s and 18 s. At 19.4 s RF is missing while client readings continue. Repeat with **Both · separate**. Channel 36 shows A only. Choose **Separate capture on channel 44** to inspect B in a new run. Try the OFDMA question. A setting alone cannot establish scheduling. Check suitable AP counters or an independent wireless capture.

WLAN-001 has independent scripted RF and client fixtures. A alone, B idle, shared and separate are available in 5 GHz and 2.4 GHz (1/1 and 1/11). The script changes little under light load and shows increased latency in one bulk example. These are teaching examples. They predict no real experiment outcome.

## Controls and interpretation

- **Guided** offers ten exercises. Select the exercise, follow its timed hints and read the debrief at the end. Compare the two loads in the busy 5 GHz exercise. The receiver exercise includes disconnection, a gain change and clipping.
- **Sandbox** changes gain, tuning or synthetic signal level and can inject two seconds without samples. Restart repeats the timed sequence. Editing earlier replaces later changes. Reset restores the reference. A retune or gain change clears incompatible histories. The full recording retains each configuration.
- **Playback** supports 0.25× through 4×. Use Tab and Shift+Tab, Space or Return on buttons, and the arrow keys on the seek bar. Step advances by one observation, including a gap. Loop restarts with clean analysis state. Turn looping off for a debrief. Speed changes affect viewing only.
- **Cursor**. Focus the plot. Left and right move one bin, or ten with Shift. Up and down move in time. Escape returns to the current sample. A time in a hatched interval has no measured power. A blank future region has not been sampled. An amber edge marks rows with shorter gaps. It is wider where one gap fills more of the row. On a USB waterfall a reading covers everything under the pointer, because each snapshot lasts well under a millisecond. It gives the time range, the highest level there and how many snapshots that covers.
- **Scale**. The horizontal axis uses ascending bin centres in MHz. The top trace gives the current power, linear-power mean and highest value per bin. The waterfall runs downwards with a matching intensity key. Where snapshots or bins share a point on screen, it shows the highest level. Display floor and range affect colours and trace height only. A held peak retains earlier valid evidence until cleared.
- **Average**. The dotted line is the mean power in each bin, worked out from linear power. In Training it covers the last 1 to 32 frames, as you choose, and starts again after any gap. For USB, live or recorded, it covers every snapshot in the last 0.1, 0.5 or 1 second, and the key says how many that is. It carries on across the short gap that follows every USB snapshot. It starts again after a gap of 20 ms or more, after lost or skipped data, and when settings change. Choose the length under **Display settings**. Recordings and exports keep the original values.
- **Whole USB recordings**. Reopen one and the waterfall shows all of it at once, before you press **Play**. An arrow on the right marks the current position. Each row holds many snapshots and shows the highest level in each bin. The key under the plot gives the time a row covers. A single short burst stays visible, but activity that comes and goes can look like a solid block. A block means that something was received in every row, not that it was transmitting throughout. Point anywhere on it for a reading. Click, or press Enter, to go to the snapshot with the highest level there and read its exact values. Playback nearly always stops between two snapshots, so the top chart keeps the latest one and the readout gives its time. In a gap of 20 ms or more it shows **No sample**.
- **Live USB capture**. This keeps the same 30-second axis as Training, but holds only about the last 1.3 seconds. Point at the waterfall for a reading of what had arrived by then. Anything older reads **No longer shown**, but is still in the recording.
- **Meaning**. Simulation uses dBFS relative to a modelled digital ceiling of 0 dBFS. Modelled sources and noise sum in linear power before conversion to decibels, clipping and rounding to 0.01 dB. USB uses a different relative reference. Neither is calibrated Wi-Fi RSSI in dBm. Samples can miss short events. An occupied fraction of snapshots is not airtime.

## Evidence and privacy

**Record** starts a new journal. **Stop recording** retains the observed portion. Recording disables seeking and looping. If you open another page while recording, Beacon asks first. The recording carries on until you choose **Stop and leave**, which saves it in History. **History** lists local originals and lets you replay or save copies. **Compare** requires the same origin, units, fixed tuning, gain and layout. The comparison summarises measured peaks and missing durations.

The desktop writes unencrypted `.spectrum` files under `~/Library/Application Support/PiNT Beacon/Spectrum` or `%LOCALAPPDATA%\PiNT Beacon\Spectrum`. Display settings include session limits. Defaults are 16 MiB and 30 recordings, adjustable to 1–32 MiB and 1–100 recordings. Each file also has a 200,000-event ceiling. At the limit capture ends, saving space for the footer. See [how long a USB recording lasts](spectrum-hardware.md#recording-length). If History fills, move files to a separate archive or raise its count. Nothing is automatically pruned.

**Link workspace** stores an optional index of local recording IDs in the current `.beacon` document. Only demo workspaces accept training links. Use the folder menu to load a demo first. Physical evidence belongs to live workspaces. Copies moved to another computer need **Open**. Missing files and unknown indexes leave survey readings intact. A trace cannot open a device or start a test. Keep original files private. CSV has a row for every snapshot and gap. Its `bins_ascending` column puts the levels in square brackets, so a spreadsheet does not read a negative one as a formula. The printable report has a row for each second, with its highest level, number of snapshots, missing time and longest gap. Exports hide receiver and run IDs by default. Reports retain units, recording origin, settings and timing limitations.

Both redacted CSV and printable HTML retain the UTC recording start, elapsed times and measurements. Check whether those times could identify a site or event. The exporter version identifies the app that wrote the report. The two versions below describe the recording format.

A recording is a journal containing a JSON header, one JSON object per frame or gap, and an end record. Each line is UTF-8 with a final newline. The header includes source identity, UTC start, settings, annotations and applicable Lab and generator metadata. Playback reads saved numbers directly. An interrupted write can recover complete lines up to the last flush. The unfinished tail can be lost. Unsupported formats and invalid complete rows are rejected. This format records provenance but does not authenticate a file's author.

- **Version 1** is used for Training, and for USB recordings made by 0.7.2 and earlier. Events carry sequence, monotonic offset and duration in seconds, origin, receiver, settings, quality flags and ascending power bins or a missing reason.
- **Version 2** is used for new USB recordings. It keeps every snapshot, value and gap, with no thinning or averaging. Events carry sequence, offset and duration as before. Origin, receiver and settings come from the header. Flags, counters and the missing reason appear only when they differ from the last event of the same type. `power` holds the receiver's original codes in base64, one byte per ascending bin. Each level is `(code − 255) / 2` dB relative. Offset or duration multiplied by the `rate` setting, then rounded, gives the exact sample count.

This version of Beacon opens both. Beacon 0.7.2 and earlier refuse version 2 and mark it unsupported in History. To share new USB readings with someone on an older copy, use **Export** and choose CSV.

## Development and checks

Add an object to `ui/spectrum_lessons.js` with a unique ID, name, duration, seed, channel, learning fields, timed cues and `signal(t, seed)`. Return components as `[centreMHz, peakDbfs, widthMHz]`. Return an empty array for quiet. Use `gap(t)` for missing samples and `gain(t)` for deliberate gain changes. Use independent seeded streams keyed by time. Add a test for the observable pattern. Keep answers away from the plot and blind controls.

The reference uses first centre 2427 MHz, 256 bins at 78.125 kHz, snapshots at tenths of a second and half-open windows. Bin 160 steps from −40 to −55 dBFS, then bin 96 reads −45 dBFS. The level oracle allows 0.1 dB for quantisation and display rounding. Expect 280 valid observations and 20 missing times. The aggregate display retains up to 30 seconds, 4096 events or 1,048,576 bin slots, whichever fills first. The waterfall of a reopened USB recording is drawn from the recording itself, so those limits do not shorten it. Recording has its own budget.

Run these commands from the project root on Mac. The desktop scripts use test doubles and temporary files. The real-time test uses a simulated clock at 1×. The optional screenshot flag captures the Mac web view locally.

```sh
.venv/bin/python -m unittest discover -s tests
for suite in tests/*.cjs; do node --expose-gc "$suite" || exit 1; done
.venv/bin/python tests/spectrum_smoke.py --snapshots --round-trip
.venv/bin/python tests/spectrum_smoke.py --round-trip --realtime
.venv/bin/python tests/spectrum_smoke.py --crash-recovery
.venv/bin/python tests/spectrum_usb_soak.py
.venv/bin/python tests/spectrum_smoke.py --usb --full
for suite in desktop live_map lab iperf; do .venv/bin/python "tests/${suite}_smoke.py" || exit 1; done
```

The recovery check forcibly closes a disposable child process during a partial write. A fresh process opens the recording paused and checks the intact observations and original files. The USB stress test uses an in-memory cable with 625 packets per second for one minute, a corrupt packet and a one-second pause in reading from the queue. The packet rate is a test input. The USB window check opens a constructed 20-second recording and the one it has just captured. It finds one loud snapshot on screen in each and clicks through to it. During the capture it also points at that snapshot in the live waterfall, and it checks the average against a separate calculation. The full USB check instead uses the rate [one board sent](spectrum-hardware.md#recording-length) at 256 bins. It records in a hidden window until the 32 MiB limit, about 43 seconds, because macOS slows hidden apps after 30 seconds and Windows slows their timers.

For the protocol revision, receiver setup, fault handling and physical results table see [Experimental USB receiver](spectrum-hardware.md).

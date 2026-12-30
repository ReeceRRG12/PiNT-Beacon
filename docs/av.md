# AV video path in Lab

Use this test to answer a question at a particular spot. Can this path carry the selected video load with room to spare? Beacon uses synthetic UDP traffic. A wireless result applies only to that wireless path. It cannot qualify a separate wired NVX installation or certify a codec, picture quality, multicast forwarding or switch behaviour.

**Test status.** Beacon 0.8.7 has been checked offline against the [Flow 0.6.7 AV v1 kit](https://github.com/ReeceRRG12/PiNT-Flow/tree/v0.6.7/flow/av/v1) with simulated iPerf3 events. Flow’s **AV video path → Live peer** is in beta. Live interoperability, adapter behaviour and actual pacing still need field validation.

## Read an example without sending traffic

Choose **Lab → AV video path → Example result**. The fictional laptop at Stage left, Row 4 stays on the same 5 GHz access point and channel 36. Signal changes from −52 to −56 dBm and the transmit link rate drops from 866 to 780 Mbps. Noise stays at −94 dBm. The receive link rate is unavailable.

| Trial | Requested | Sent | Received | Loss | Jitter |
| --- | ---: | ---: | ---: | ---: | ---: |
| Upper probe, 5 s | 700 Mbps | 699.99936 Mbps | 699.888 Mbps | 58 packets | 0.1 ms |
| Confirmation, 30 s | 600 Mbps | 600 Mbps | 600 Mbps | 0 packets | 0.1 ms |

The 700 Mbps probe lost 0.0159% overall. All 58 losses occurred between seconds 2 and 3, when loss reached 0.0795%. The repeat also lost packets. The confirmed rate supports a **485 Mbps working bitrate** with the default reserve. Adaptive 1080p60 fits. Adaptive UHD30 exceeds that budget. The samples cannot tell us what caused the loss.

Choose **AV video path** and select a simulation to try nine scenarios including sender limitations, missing feedback, early termination and cancellation. Review and authorise each replay. Simulations run on an accelerated clock and never open an adapter or start iPerf3.

## Set up one path

1. Give the location a useful name such as “Front row, aisle side”. Beacon refuses a name that reads like a password or token, because reports can be shared. Pick the local interface and the other computer's LAN IPv4 address. Beacon must be able to verify the OS route uses that interface and source. Selecting an adapter does not change routing.
2. Choose the profile or custom bitrate, headroom and UDP ceiling. **Quick** checks one request. **Stepped search** measures 100 Mbps increments and includes the exact ceiling. For a custom reserve, search can establish more capacity than the shared quick check.
3. Select the laptop's position and the signal direction. Forward at the encoder end sends from Beacon. Forward at the decoder end receives in Beacon using iPerf3 reverse mode. Selecting the reverse path swaps these. Reverse evidence gets its own result and cannot establish forward capacity.
4. Beacon owns the local client. The other computer needs a matching **Flow AV supervised peer** set to the opposite position with the same direction, addresses, ports and load plan. It must approve each session and bound each one-off listener. A plain iPerf3 server, Flow LAN speed server or controller cannot supervise this test. The existing [iPerf3 tool](iperf3.md) remains available for ordinary tests.
5. Use directly addressed hosts without address or port translation, MTU of at least 1,228, a compatible iPerf3 at each end and a trusted test network. The defaults are TCP 5212 for supervision and TCP plus UDP 5201 for iPerf3. Restrict access to the two approved hosts. The invitation protects supervision, while the iPerf3 port accepts a connection without an invitation. Beacon uses the packaged iPerf3 when available. Source builds need a trusted executable. Windows requires experimental opt-in.
6. **Review test** shows the interface, direction, peak UDP payload, tagged Ethernet estimate, worst-case load time and hard deadline. Review the peer separately. Paste the private single-use invitation, tick the isolated network or maintenance window approval and choose **Start AV test**. Approval expires after two minutes. Editing requires a fresh approval. Never authorise a load that could disrupt a working show.

**Stop** interrupts pairing or terminates the local client and signals the peer. Closing the app also cancels. Surveys, imports, simulations and opening an example never trigger a live trial.

## What counts as evidence

Beacon binds the chosen source, checks ownership, route and gateway, then checks both iPerf3 endpoints and the session cookie. It records conditions before and after each trial, rechecks after the peer is ready and samples during load roughly once a second. Expand a trial to see the observations. Wi-Fi readings include the SSID, BSSID, band, channel, signal, noise and transmit and receive link rates where supplied. Link rates are physical layer readings. Ethernet omits radio evidence even if Wi-Fi is connected.

A changed route, AP, SSID, band or channel, an ambiguous association or a missing required BSSID or channel blocks a single-path recommendation. Check permissions and review again. Missing optional readings are shown as unavailable. A brief change between samples can escape detection. Source binding and route observations cannot prove every hop or the physical route of every packet on a multihomed host.

### Safety and scoring

- One paced IPv4 UDP stream with 1,200-byte payloads, one-second reports and a 1 ms pacing timer. No TCP throughput fallback. The ceiling is 1 to 940 Mbps. At 940 Mbps the tagged Ethernet estimate is about 995 Mbps. Actual airtime and other overheads vary. See the [ESnet iPerf3 options](https://software.es.net/iperf/invoking.html).
- Probe for 5 seconds. Stop increasing at the first non-clean rate. Repeat a borderline trial once and keep the worse observation. Confirm the best clean request for 30 seconds. If that fails or is borderline, try the preceding clean candidate. At most 15 trials, 175 seconds under load and 240 seconds overall.
- Both ends monitor sender pacing and receiver loss. Two consecutive intervals of at least 1% loss or zero delivery stop the run. Missing feedback or peer activity for two seconds, conflicting endpoints or conflicting verdicts prevent a recommendation. A full sender interval over its elapsed-time allowance by more than 0.5% plus one datagram trips the pacing guard.
- Beacon compares the peer’s final byte count, packet count and role with the client’s copy. It checks the peer’s receiver summary on upload and its sender summary on download. Missing or conflicting counters make the trial inconclusive.
- iPerf3 can finish a send while it resets an interval counter. The interval samples can then add up to less than the final sender total. Beacon shows the difference in bytes, including in redacted reports. It allows at most one 1,200-byte datagram per sender interval in aggregate, provided each sample contains whole datagrams and the samples cover at least 99% of scheduled bytes. Larger gaps, partial datagrams and overcounts are inconclusive. No missing bytes are added to the receiver’s measurements.
- Clean requires at least 99% of the requested rate sent and received overall, at least 95% received in each full interval, zero lost packets and jitter at most 1 ms throughout. Below-target sender performance is inconclusive. Beacon rejects imported clean, borderline or failed trials if the sender rate is missing or below 99% of the request. Loss up to 0.1% or jitter above 1 through 2 ms is borderline if other checks pass. The worst interval puts a second with no packets first, then ranks loss, jitter and lowest throughput. A second with no packets has no loss or jitter figure.
- A closing fragment under 50 ms near the scheduled end is checked with the last full interval for throughput. Its loss and jitter count separately. A download may have up to 5 ms of extra sender time with a corresponding bounded packet count, only with full, lossless receiver coverage and consistent totals. The report discloses unmatched packets and gives no throughput credit for them.

## Interpret the budget

The highest clean probe is provisional. Only a clean confirmation establishes a sustained rate. Use the lowest of the request, sender rate and receiver rate across that rate's clean trials. A clean ceiling establishes a lower bound.

The shared Flow v1 plan reserves 15% of that payload and allows another 5% of the video rate for AV overhead. Its quick request is the whole Mbps needed at 99% delivery, rounded up and capped at the approved ceiling. Beacon lets you select a local reserve from 1 to 90%. Paired tests retain the shared probe plan so both supervisors agree. Beacon shows the adjusted budget alongside the original Flow budget. Offline simulations using a different reserve use a Beacon-only plan.

- Working bitrate in Mbps is the floor of `payload × (100 − reserve %) / 105`.
- Target headroom in percent is `100 − 105 × target / payload`. A negative result is a shortfall.
- A DM-NVX-363 pair with Pixel Perfect Processing has no recommended fixed setting below 200 Mbps. A custom 1 to 950 Mbps target is generic and carries no device recommendation.

| DM-NVX-363 profile | Budget |
| --- | ---: |
| Fixed | 200 to 950 Mbps, limited to the working budget |
| Adaptive 1080p60 | 400 Mbps |
| Adaptive UHD30 | 517 Mbps |
| Adaptive UHD60 | 750 Mbps |
| Adaptive DCI 4K60 | 782 Mbps |
| Variable | 750 Mbps peak |

The adaptive rate follows the input format. Fractional rates round up for budgeting. Fixed 4K60 below 350 Mbps can produce a black screen. Check the [model specifications](https://docs.crestron.com/en-us/9496/Content/Topics/Specifications/Specifications-363.htm), [encoding modes](https://docs.crestron.com/en-us/9496/Content/Topics/Overview/Features-363.htm) and [adaptive table on printed page 23](https://www.crestron.com/getmedia/8142cddd-b441-4751-b6e7-e2d7518a6c8f/mg_pm_dm_nvx_36x%28c%29#page=29). Retain Crestron's [network design requirements](https://docs.crestron.com/en-us/9496/Content/Topics/AV-over-IP_Network-Design.htm). The thresholds and reserve are planning rules from Flow.

## Share a report

Use **Import AV JSON** to review [Flow AV v1](../ui/av/result.schema.json) or a Beacon AV file. A label entered before importing a plain Flow report stays outside its measurements. A file's origin cannot be independently verified. An imported report never supplies a command or a test approval.

- **Export Flow AV v1** excludes Beacon radio readings and the location label. Simulation exports keep the measurements. With redaction on, Beacon replaces free text and custom scenario names. Clear redaction to preserve the original descriptions. Live Flow v1 requires endpoint addresses, ports and a timestamp. Clear redaction only when sharing these is appropriate.
- **Export Beacon JSON** saves a separate `beacon.av/1` file with the result, local reserve, location and any route and radio evidence. Redaction is on by default. It removes the location, timestamps and ports, replaces addresses and radio identifiers with consistent aliases, and removes arbitrary free text. Channel, signal, rates and trial measurements remain. Redacted live results use the Beacon format because Flow requires original endpoints.

Export before replacing the result, changing workspace or quitting. The AV tool keeps the latest result in memory. Existing survey, Lab, iPerf3 and Flow network reports keep their formats.

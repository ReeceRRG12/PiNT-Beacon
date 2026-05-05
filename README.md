# 📡 PiNT-Beacon

> A macOS Wi-Fi channel analyser built on CoreWLAN. Visualise 2.4 GHz and 5 GHz network density across all channels — identify congestion, spot rogue APs, and make smarter channel planning decisions.

Part of the **PiNT** (Pi Network Tools) suite.

---

## Overview

PiNT-Beacon is a lightweight, open-source Wi-Fi analyser for macOS. It uses Apple's CoreWLAN framework to scan for nearby networks and visualise channel utilisation across the **2.4 GHz** and **5 GHz** bands.

It's built for Wi-Fi professionals, network engineers, and curious tinkerers who want a no-nonsense view of the RF environment around them — without the overhead of a full commercial product.

> **Note:** PiNT-Beacon performs an **active scan** (CoreWLAN sends probe requests) rather than true passive monitoring. Results are snapshots; continuous awareness requires polling. This is a CoreWLAN limitation, not a bug.

---

## Features

- 📶 Scan for nearby Wi-Fi networks across 2.4 GHz and 5 GHz bands
- 📊 Visualise channel utilisation — see which channels are crowded at a glance
- 🔍 Per-network detail: SSID, BSSID, RSSI, channel, band, channel width, security
- 🔄 Configurable scan interval / manual refresh
- 🖥️ Native macOS app — built with Swift and CoreWLAN

---

## Platform & Hardware

| Requirement | Details |
|---|---|
| **OS** | macOS 13 Ventura or later |
| **Architecture** | Apple Silicon (M1+) and Intel |
| **Bands supported** | 2.4 GHz (Ch 1–13), 5 GHz (Ch 36–177) |
| **6 GHz (Wi-Fi 6E)** | Not yet — planned for M2+ hardware support |

> Apple Silicon Macs expose significantly more adapter capability through CoreWLAN than most Windows-based alternatives, making macOS the natural home for a tool like this.

---

## Why CoreWLAN?

Apple's CoreWLAN framework (`CWWiFiClient`, `CWInterface`) provides direct access to:

- Scan results including BSSID, SSID, RSSI, channel number, channel band, and channel width
- Information Elements (IEs) from beacon frames
- Interface state and association details

This is all available without requiring kernel extensions, monitor mode, or special entitlements for local/sideloaded builds — making it an ideal foundation for a macOS-native Wi-Fi tool.

---

## Getting Started

> 🚧 **This project is in early development.** The repo is a placeholder while the initial build is underway.

### Prerequisites

- Xcode 15 or later
- macOS 13 Ventura or later
- An Apple Silicon or Intel Mac with a Wi-Fi adapter


### Permissions

PiNT-Beacon requires the **Location Services** permission to be granted — this is a macOS requirement for apps that access Wi-Fi scan data (BSSID/SSID visibility is gated behind location since macOS 10.15 Catalina).

You will be prompted on first launch.

---

## Roadmap

### v0.1 — Foundation
- [ ] CoreWLAN scan integration
- [ ] Channel list view: networks grouped by band and channel
- [ ] Basic RSSI indicator per network
- [ ] Manual refresh

### v0.2 — Visualisation
- [ ] Channel graph: bar/histogram view of network density per channel (2.4 GHz and 5 GHz)
- [ ] Channel overlap visualisation (especially relevant for 2.4 GHz — channels 1, 6, 11)
- [ ] Colour-coded congestion indicators

### v0.3 — Detail & Polish
- [ ] Per-network detail panel: full IE data where available
- [ ] Auto-refresh with configurable interval
- [ ] RSSI history / signal strength over time
- [ ] Export scan results (CSV / JSON)

### Future
- [ ] 6 GHz band support (Wi-Fi 6E) — requires M2 or later hardware
- [ ] Channel recommendation engine ("best channel" suggestions)
- [ ] Raspberry Pi remote scan agent integration (via PiNT ecosystem)

---

## Limitations

- **Active scan only** — CoreWLAN does not support true passive/monitor mode scanning on standard macOS. Probe requests are sent during each scan.
- **Snapshot results** — each scan is a point-in-time result; continuous monitoring requires repeated polling.
- **Hidden SSIDs** — networks not actively broadcasting their SSID will not appear unless a directed probe is used.
- **No packet capture** — PiNT-Beacon is a scanner, not a protocol analyser. For deep packet inspection, use Wireshark with a monitor-mode capable adapter.
- **6 GHz not supported on M1** — the M1 Wi-Fi adapter supports 2.4 GHz and 5 GHz only.

---

## Part of the PiNT Suite

PiNT (Pi Network Tools) is a collection of open-source network utilities. PiNT-Beacon is the Wi-Fi channel analysis tool in the suite.

| Tool | Description |
|---|---|
| **PiNT-Beacon** | Wi-Fi channel analyser for macOS ← *you are here* |
| *(more coming)* | |

---

## Contributing

Contributions are welcome. If you're a Wi-Fi professional with thoughts on what data matters most, open an issue — this tool is being built with real-world network engineering use cases in mind.

Please open an issue before submitting a significant PR so we can discuss the approach first.

---

## License

MIT License — see [LICENSE](LICENSE) for details.

---

## Acknowledgements

- Apple's [CoreWLAN](https://developer.apple.com/documentation/corewlan) framework documentation
- The wider WLAN engineering community for keeping 802.11 interesting

---

*PiNT-Beacon is not affiliated with or endorsed by Apple Inc.*

Got questions or feedback? Reach out at reece@pinetworktools.com

Built as a Swift learning project — vibe coded with Claude 🍺

Fully open source — built with ❤️ for the networking community

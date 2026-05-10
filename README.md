# 📡 PiNT-Beacon

> A Raspberry Pi Wi-Fi channel analyser with a web interface. Visualise 2.4 GHz and 5 GHz network density across all channels — identify congestion and plan smarter channel allocation.

Part of the **PiNT** (Pi Network Tools) suite.

---

## Overview

PiNT-Beacon is a lightweight, open-source Wi-Fi analyser built to run on a Raspberry Pi. It scans for nearby networks using Linux wireless tools and serves a web interface on **port 5001** for visualising channel utilisation across the **2.4 GHz** and **5 GHz** bands.

It's built for Wi-Fi professionals, network engineers, and curious tinkerers who want a no-nonsense view of the RF environment around them — running 24/7 on cheap hardware in the corner of a lab or office.

> **Note:** PiNT-Beacon performs active scanning (`iw`/`iwlist` scan) rather than true passive monitoring. Results are snapshots; continuous awareness requires polling. This is a Linux wireless tool limitation on most Pi hardware, not a bug.

---

## Features

- 📶 Scan for nearby Wi-Fi networks across 2.4 GHz and 5 GHz bands
- 📊 Visualise channel utilisation — see which channels are crowded at a glance
- 🔍 Per-network detail: SSID, BSSID, RSSI, channel, band, channel width, security
- 🌐 Browser-based interface — accessible from any device on the network
- 🔄 Configurable scan interval / manual refresh
- 🥧 Runs on Raspberry Pi — headless, low power, always-on

---

## Platform & Hardware

| Requirement | Details |
|---|---|
| **Hardware** | Raspberry Pi 3B+ or later (Pi 4 / Pi 5 recommended) |
| **OS** | Raspberry Pi OS (Bookworm or Bullseye), 64-bit |
| **Wi-Fi adapter** | Built-in Pi adapter or USB 802.11ac/ax adapter |
| **Bands supported** | 2.4 GHz (Ch 1–13), 5 GHz (Ch 36–177) |
| **Web interface** | `http://<pi-ip>:5001` |
| **Python** | 3.10 or later |

> The built-in Wi-Fi adapter on Pi 3B+/4/5 supports both 2.4 GHz and 5 GHz. For simultaneous scanning of both bands without association drop, a secondary USB adapter is recommended.

---

## How It Works

PiNT-Beacon uses standard Linux wireless tooling to gather scan data:

- `iw dev <interface> scan` — primary scan method, provides SSID, BSSID, RSSI, channel, channel width, and IEs
- Falls back to `iwlist <interface> scan` if `iw` is unavailable
- Scan results are parsed and served via a Python web server (Flask) on port 5001
- The frontend polls for updated data and renders channel graphs in the browser

No kernel modules, no monitor mode, no special drivers required for basic operation.

---

## Getting Started

> 🚧 **This project is in early development.** The repo is a placeholder while the initial build is underway.

### Prerequisites

- Raspberry Pi running Raspberry Pi OS
- Python 3.10+
- `iw` and `wireless-tools` installed (`sudo apt install iw wireless-tools`)
- Wi-Fi interface not managed exclusively by NetworkManager (or with scan permissions granted)

### Installation

```bash
git clone https://github.com/reece/PiNT-Beacon.git
cd PiNT-Beacon
pip install -r requirements.txt
```

### Running

```bash
sudo python app.py
```

> `sudo` is required for `iw scan` on most Pi configurations. See the [Permissions](#permissions) section for alternatives.

Then open a browser on any device on the same network:

```
http://<your-pi-ip>:5000
```

### Run as a Service

To run PiNT-Beacon automatically on boot:

```bash
sudo cp pint-beacon.service /etc/systemd/system/
sudo systemctl enable pint-beacon
sudo systemctl start pint-beacon
```

---

## Permissions

`iw dev scan` typically requires root or `CAP_NET_ADMIN`. Options:

1. **Run with `sudo`** — simplest for a lab environment
2. **Grant capability** — `sudo setcap cap_net_admin=eip $(which python3)` (use with care)
3. **sudoers entry** — allow the pi user to run `iw scan` without a password

---

## Roadmap

### v0.1 — Foundation
- [ ] `iw` scan integration and parser
- [ ] Channel list view: networks grouped by band and channel
- [ ] Basic RSSI indicator per network
- [ ] Flask web server on port 5001
- [ ] Manual refresh

### v0.2 — Visualisation
- [ ] Channel graph: bar/histogram view of network density per channel (2.4 GHz and 5 GHz)
- [ ] Channel overlap visualisation (especially relevant for 2.4 GHz — channels 1, 6, 11)
- [ ] Colour-coded congestion indicators

### v0.3 — Detail & Polish
- [ ] Per-network detail panel
- [ ] Auto-refresh with configurable interval
- [ ] RSSI history / signal strength over time
- [ ] Export scan results (CSV / JSON)

### Future
- [ ] Channel recommendation engine ("best channel" suggestions)
- [ ] Multi-adapter support for simultaneous dual-band scanning
- [ ] 6 GHz band support (Wi-Fi 6E) — requires compatible USB adapter
- [ ] Integration with other PiNT tools

---

## Limitations

- **Active scan only** — standard Linux Wi-Fi scanning sends probe requests. True passive monitoring requires monitor mode and a compatible adapter.
- **Snapshot results** — each scan is a point-in-time result; continuous monitoring requires repeated polling.
- **Hidden SSIDs** — networks not broadcasting their SSID will not appear without directed probes.
- **No packet capture** — PiNT-Beacon is a scanner, not a protocol analyser. For deep packet inspection, use Wireshark with a monitor-mode capable adapter.
- **Scan disrupts association** — on a single-adapter Pi, scanning may briefly interrupt the active Wi-Fi connection. Use Ethernet for the Pi's management connection in production.

---

## Part of the PiNT Suite

PiNT (Pi Network Tools) is a collection of open-source network utilities designed to run on Raspberry Pi hardware.

| Tool | Description |
|---|---|
| **PiNT-Beacon** | Wi-Fi channel analyser ← *you are here* |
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

- The `iw` and `wireless-tools` maintainers
- The wider WLAN engineering community for keeping 802.11 interesting

---

*PiNT-Beacon is not affiliated with or endorsed by the Raspberry Pi Foundation.*

Got questions or feedback? Reach out at reece@pinetworktools.com

Built as a Python learning project — vibe coded with Claude 🍺

Fully open source — built with ❤️ for the networking community

# Access point details

Open **Frequency map**, choose a band and select a row under **Visible beacons**. The network name (SSID), radio address (BSSID) and advertised AP name can all be different. Radios with the same name remain separate. Search includes the new fields. Click **Access point** to sort by AP or device name.

## What the fields mean

| Field | Evidence |
| --- | --- |
| AP name | A name supplied in a recognised vendor element. The source beside the label identifies the format. |
| Device name | A WPS device label. It might be generic or different from the AP name. The list uses a WPS label when the AP name is missing. |
| Make, model and model number | WPS manufacturer, model name and model number, when present. A Fortinet system element can also supply a model. |
| BSSID prefix (OUI) | Registered owner of the first three address bytes in a local subset of the [IEEE MA-L register](https://standards-oui.ieee.org/oui/oui.csv). An owner can be an OEM. It cannot establish a product model. |
| Unknown | The scan supplied no usable value. The compact list uses a dash when it has nothing to show. |
| Conflicting values | Different values were advertised for the same field. Beacon leaves the field blank in exports and records the conflict. A Cisco name cut short to fit the older 16-byte field counts as the same name, and Beacon shows the full one. |

These are observations. A device can advertise inaccurate text. The offline register covers selected vendors only. Beacon skips local, multicast, missing and all-zero addresses for prefix lookups. It never fills in a make from an element type, address owner, SSID, device name or network name.

In the **demo**, search the 5 GHz band for **Loft-01** to see a Ruckus-format name. Search **Summit S6** to find two simulated WPS devices. Select a row to see its evidence. Open **Survey → Walk** and compare 5 seconds with 20 seconds on the example route. The names are fictional.

## Taking a survey

1. On a network you are authorised to survey, record a scan in **Frequency map** before sampling or walking. A connection reading alone can lack the advertised fields.
2. Check one known BSSID against the AP inventory. On some networks AP name advertising is disabled. [Cisco](https://www.cisco.com/c/en/us/td/docs/wireless/controller/9800/17-15/config-guide/b_wl_17_15_cg/m_advertise_apname.pdf) and [Ruckus](https://docs.ruckusnetworks.com/prod/ruckus-docs/sz-700-networkmanagementguide-sz300sz144vsz/%24/CreatingaWLANConfigurationGUID-52C7C338-450C-4C3A-A45B-BD96E88F086B19.1.1en-US) document optional advertisements.
3. Inspect **Connection details**, a stationary pin or a walk reading. A line marked **From scan** gives the time of the most recent saved scan at or before the reading. For pins it refers to the last sample. The scan may be old. Check its date and time.
4. A label needs a unique matching BSSID in that scan and compatible band, channel, SSID and interface when known. A missing, ambiguous, conflicting or explicitly cached match leaves the line out. A later scan cannot label an earlier walk. The feature adds no scans or management requests.

### Saving and sharing

Version 1 surveys retain the original `ie_hex` from the operating system. Reopening a survey recalculates the display from available evidence. Older files without that evidence can still show a prefix owner. Scan comparison still matches by BSSID. The name does not affect AP change counts, signal, channel calculations or position estimates.

In **Compare scans**, an associated radio can still appear when its only reading is cached. The Access point column shows **Older reading** in that case. **Ambiguous BSSID** means more than one row in that scan has the address. Beacon withholds the name in both cases and keeps the original rows for inspection.

The survey CSV and the **Beacons** sheet in Excel append AP name, WPS device name, advertised make, model, model number, BSSID OUI registrant, field sources and conflicts. Review these files and the original survey before sharing. Names can reveal locations, and raw bytes can include other device identifiers. The printable HTML summary and Walk CSV gain no AP identity fields.

### Evidence and limits

Beacon uses [Core WLAN informationElementData](https://developer.apple.com/documentation/corewlan/cwnetwork/informationelementdata) on macOS and the entry-relative offset and length in [WLAN_BSS_ENTRY](https://learn.microsoft.com/en-us/windows/win32/api/wlanapi/ns-wlanapi-wlan_bss_entry) on Windows. Scan data can come from beacons or probe responses and can be missing, combined or cached. The scan timestamp does not establish the transmission time of a particular frame.

- [Cisco Aironet](https://github.com/wireshark/wireshark/blob/v4.6.0/epan/dissectors/packet-ieee80211.c#L31564-L31595) uses the 16-byte name at offset 10 in element 133. [Cisco AP Name v2](https://github.com/wireshark/wireshark/blob/v4.6.0/epan/dissectors/packet-ieee80211.c#L19964-L20055) and [Aruba](https://github.com/joshschmelzle/lswifi/blob/main/lswifi/elements.py#L2112-L2128) use specific vendor headers.
- Vendor names use a matching [organisation identifier](https://github.com/wireshark/wireshark/blob/master/epan/oui.h#L45-L102) and subtype. Formats include [Ruckus, Mist, Ubiquiti, eero, Meter, Telecom Infra Project and Alcatel-Lucent](https://github.com/wireshark/wireshark/blob/master/epan/dissectors/packet-ieee80211.c#L21640-L21768), [Arista](https://github.com/wireshark/wireshark/blob/master/epan/dissectors/packet-ieee80211.c#L22144-L22155) and [Belden](https://github.com/wireshark/wireshark/blob/master/epan/dissectors/packet-ieee80211.c#L22280-L22291).
- [Fortinet](https://github.com/wireshark/wireshark/blob/v4.6.0/epan/dissectors/packet-ieee80211.c#L20681-L20732) system type 10 carries nested name and model fields. [WPS attributes](https://w1.fi/wpa_supplicant/devel/wps__defs_8h_source.html) `1011`, `1021`, `1023` and `1024` (hex) carry [device name, manufacturer, model name and model number](https://www.wireshark.org/docs/dfref/w/wps.html).
- A radio can supply up to 65,535 bytes of information elements. Only complete elements and well-formed nested lengths are used. Unknown formats, malformed text and control characters are skipped. Text is displayed literally. Serial numbers and UUIDs are never promoted into the new fields.

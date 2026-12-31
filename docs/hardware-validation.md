# Real-hardware validation checklist

A mock server is not a real printer. Before a stable release, check each printer type with real hardware and fill in one row per protocol. Run the checks at the printer. Stop on any failed emergency-stop test. If a test fails, attach the local problem log from **Help > Show Problem Log**.

Columns: **Printer and firmware**, **Connection**, **Status**, **Start print**, **Pause, resume and cancel**, **Emergency stop**, **Camera**, **Phone view**, **Result**, **Signed by**, **Date**.

| Protocol | Printer and firmware | Connection | Status | Start print | Pause, resume and cancel | Emergency stop | Camera | Phone view | Result | Signed by | Date |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| OctoPrint | | | | | | | | | | | |
| Moonraker/Klipper | | | | | | | | | | | |
| PrusaLink | | | | | | | | | | | | |
| Bambu Lab (experimental) | | | | | | | | | | | | |

Keep Bambu Lab marked **experimental** until its row passes. Do not label a release stable until the table has one completed row for each protocol.

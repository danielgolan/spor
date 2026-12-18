# SPOR – Minimalistisk Kollektivsimulator

En minimalistisk nordisk kollektiv- og togsimulator bygget for portrettvisning på mobil i nettleser, inspirert av *Mini Metro*.

## Funksjoner
- **Forsinket årsak–virkning:** Valgene dine på materiell-vedlikehold, spor & signal og bemanning/turnus påvirker slitasje, sporhelse og utmattelse over 1–3 måneder. Sparebluss i dag slår tilbake som signalfeil, togstans og sykefravær senere.
- **Sanntidskoordinering:** Trykk på hendelser direkte på kartet for å se rotårsak, sende beredskapsteam, sette inn **Buss for tog**, eller håndtere sykefravær med overtid / reservepool.
- **Multi-modal flåte:** Regiontog (`L1`), Lokaltog (`L2`), T-bane Ring (`M1`) og Ekspressbuss (`B1` – immun mot signalfeil!), med oppgraderinger til dobbeltspor og kollektivfelt.
- **Fire årstider & sesongberedskap:** Vår, sommer, høst og vinter med regn, løvfall, snø, sprengkulde og hetebølge.
- **Incremental Skills:** 12 oppgraderinger (nivå 1–5) fordelt på *Signal & ERTMS*, *Vedlikehold & Klima*, *Bemanning & Krise* og *Kapasitet & Flyt*.
- **PWA-klar:** Kan legges til på Hjem-skjermen på mobil, med både Papir- og Nattmodus og automatisk lagring i `localStorage`.

## Lokal kjøring og testing
```bash
npm test
npm run dev
```
Åpne `http://localhost:8080` i nettleseren.

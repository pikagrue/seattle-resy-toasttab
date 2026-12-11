# Seattle Resy + ToastTab Gift Card Finder & AmEx Credit Tracker

Interactive Seattle & Eastside dining map, ToastTab eGift card detector, and AmEx Resy credit tracker.

> **Read-only guarantee:** Seeded read-only from your `Resy Restaurants` Google Sheet plus live Seattle/Eastside Resy listings—never modifies your spreadsheets.

## Features
- **Interactive Seattle & Eastside Map (Leaflet):** Color-coded pins for ToastTab Gift Card Verified, your Saved Sheet list, New on Resy, and active Resy spots.
- **ToastTab Gift Card Detector:** Automated PowerShell scanner checks any restaurant website (plus `/gift-cards` and `/giftcards`) for `order.toasttab.com/egiftcards/...` or `toasttab.com/.../giftcards`, automatically probes Toast ordering slugs (`/v3` → `/giftcards`), and flags competing POS systems (Square, Paytronix, Giftly, etc.).
- **AmEx Resy Credit Optimizer:** Tracks AmEx Gold (`$50` semi-annual), AmEx Platinum (`$100` quarterly), Delta Reserve (`$20`/mo), Delta Platinum (`$10`/mo), or custom cards—with period countdowns, ToastTab vs. Dine-in usage logs, and JSON backup export (stored locally in `localStorage`).
- **New on Resy Diff Log:** Highlights newly added and removed Seattle/Eastside venues across scans.

## Quick Start (Zero Build Required)
1. **Open directly:** Double-click `index.html`, or serve locally:
   ```powershell
   pwsh ./scripts/serve.ps1 -Port 8766
   ```
   Then open `http://localhost:8766`.
2. **Test a single restaurant website for ToastTab gift cards:**
   ```powershell
   pwsh ./scripts/scan-seattle-resy.ps1 -CheckSingleUrl "https://thebutcherstable.com"
   ```
3. **Scan all restaurants in your directory for ToastTab links:**
   ```powershell
   pwsh ./scripts/scan-seattle-resy.ps1 -ScanExisting
   ```
4. **Discover new Seattle & Eastside Resy restaurants + diff:**
   ```powershell
   pwsh ./scripts/scan-seattle-resy.ps1 -DiscoverResy -ScanExisting
   ```
   *(If Resy's Imperva WAF challenges direct API calls, pass `-ResyApiKey "<key>"` or export a venue list JSON from your browser and run `-ImportJson ./venues.json -ScanExisting`.)*

## Deploy as a Static Site
Push to GitHub and enable **GitHub Pages**, or deploy straight to **Cloudflare Pages** / **Netlify** / **Vercel** with zero build configuration.

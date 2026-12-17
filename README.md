# Voltariff

A one-page static site that shows the current Dutch dynamic electricity price for easyEnergy customers, the cheapest upcoming quarter-hour, and a horizontally scrollable timeline for today and tomorrow.

**Live:** https://delacrixmorgan.github.io/voltariff-www/

It has no build step, framework or dependencies. It's `index.html`, `style.css` and `app.js`, about 43 KB uncompressed and roughly 14 KB gzipped.

![Voltariff on desktop: the price now and the lowest upcoming price](docs/screenshots/desktop-light.png)

## Screenshots

**Timeline.** Each bar is one quarter-hour. Past slots are faded, the current slot is marked **Now**, and a dashed line separates today from tomorrow.

![Timeline of quarter-hour prices for today and tomorrow, coloured cheap, average and expensive](docs/screenshots/timeline.png)

**Dark mode and mobile.** The theme follows `prefers-color-scheme` and can be toggled from the header.

<p>
  <img src="docs/screenshots/mobile-light.png" alt="Voltariff on mobile, light theme" width="260">
  <img src="docs/screenshots/mobile-dark.png" alt="Voltariff on mobile, dark theme" width="260">
</p>

![Voltariff on desktop, dark theme](docs/screenshots/desktop-dark.png)

**Price breakdown.** The "How it works" section splits the current all-in price into its parts.

![How it works section with the live breakdown of market price, energy tax and supplier surcharge](docs/screenshots/how-it-works.png)

Screenshots were taken on 2026-12-10 with live data, so the prices in them are only an example.

## Run locally

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

You can test a fixed moment, such as a DST switch, with `?now=`:

```
http://localhost:8000/?now=2026-03-29T00:30:00Z
```

The clock keeps ticking from that moment. Prices are still fetched for the Amsterdam date of that moment.

## Data source

Prices come from easyEnergy's public price-graph API. It's **undocumented** and may change without notice.

```
GET https://price-graph.mijn.easyenergy.com/api/prices
    ?start=YYYY-MM-DD&end=YYYY-MM-DD&type=electricity&granularity=quarter
```

## Methodology

This section describes exactly how the numbers on the page are produced. All of it is in `app.js`; the API-specific parsing is in `normalise()`.

### 1. Fetching

On load, Voltariff requests one window: the Amsterdam calendar date of "now" up to (but not including) the day after tomorrow. That is today plus tomorrow, if tomorrow has been published. The request times out after 12 seconds.

### 2. Price per slot

For each slot, the price shown is the **all-in variable price per kWh, incl. 21% VAT**:

```
all-in = market price (priceIncVat) + energy tax (energyTax) + supplier surcharge (purchasePrice)
```

The API's `invoicePrice` is exactly this sum and is used when present. If it's missing, Voltariff adds up the three parts itself. Slots with no usable price or start time are skipped.

This is the number that matters for deciding *when* to use electricity: it's what one extra kWh costs you in that quarter-hour. Only the market price varies between slots; energy tax and the surcharge are a flat amount per kWh.

**Not included:** network costs, the fixed delivery fee and the energy-tax credit (*heffingskorting*). They're charged per day regardless of usage, aren't in the API, and can't be turned into a per-kWh figure without assuming a yearly consumption. Leaving them out doesn't change which slot is cheapest. The page explains them but doesn't add them.

**Not covered:** gas prices, feed-in (*teruglevering*) compensation, and other suppliers' surcharges. Other Dutch dynamic suppliers use the same day-ahead market price, but their surcharge differs, so their all-in price differs too.

### 3. Time handling

The API sends local Amsterdam times without an offset, so they can't be passed to `Date.parse` directly. Voltariff converts each wall-clock time to a real instant with `Intl.DateTimeFormat` in the `Europe/Amsterdam` zone:

- It guesses the UTC offset, checks it against the offset at the resulting instant, and corrects it once if they differ. This gives the right answer on both sides of a DST change.
- When DST ends (last Sunday of October), 02:00–03:00 happens twice. The API lists those slots twice with the same local time. If a slot's start is not after the previous one, Voltariff moves it one hour later so it lands in the second occurrence.
- Slots are sorted and de-duplicated by start time. If a slot has no valid `until`, its end is taken from the next slot's start, or from the typical (median) gap between slots.

All times on the page are shown in Europe/Amsterdam, whatever the visitor's own time zone is.

### 4. Now and Lowest

- **Now** is the slot where `start ≤ now < end`.
- **Lowest** is the slot with the lowest all-in price that hasn't ended yet. That includes the current slot, so "Lowest" can say "that's now". If several slots tie, the earliest one wins. Only today and tomorrow are considered, so the lowest price before tomorrow's prices are published is the lowest for the rest of today.

Both are recomputed every minute, on the minute.

### 5. Cheap, average and expensive

The tiers are **relative**: they compare each slot with the other slots in the visible window (today plus tomorrow, including slots that have already passed). They don't use a fixed threshold in cents.

1. Sort all visible prices.
2. Take the 33rd and 66th percentiles, using linear interpolation between neighbouring values.
3. A slot is **cheap** if its price is at or below the 33rd percentile, **expensive** if it's above the 66th, and **average** otherwise.

The thresholds are shown in the legend, for example "Cheap (≤ 33 ct)". Because the window changes when tomorrow's prices arrive, a slot's tier can change at that moment. On a day with very little price variation, "expensive" may be only a cent above "cheap".

### 6. Bars

Bar height is proportional to the price, measured from zero. The vertical scale runs from `min(0, lowest price)` to `max(0, highest price)`, so negative prices are drawn below a zero baseline instead of being clipped. Cheap bars are solid green, average bars solid grey, and expensive bars are striped.

### 7. Rounding

Prices are stored at full API precision and only rounded for display:

- The headline numbers, timeline, table and legend show **whole cents**, rounded to the nearest cent.
- The breakdown shows **one decimal**. Energy tax, surcharge and total are each rounded, and the market price line is shown as `total − tax − surcharge` so the parts add up to the total on screen.

### 8. Refreshing and offline use

- The last good response is stored in `localStorage` and shown immediately on the next visit, marked as **Offline** until a fresh fetch succeeds.
- A service worker (`sw.js`) keeps the page, styles, script and icons cached, so the app opens without a connection. It fetches them from the network first and only falls back to the cache when offline, so a new deploy shows up on the next load. It never caches the price API.
- If a fetch fails, the cached data stays on screen with an **Offline** badge and the time it was fetched.
- Data refreshes every 30 minutes, every 10 minutes after 13:00 while tomorrow is still missing, and every 2 minutes after an error. Refreshes pause while the tab is hidden and resume when it's visible again.
- At midnight the window moves forward a day and the data is fetched again.

### Limitations

- The API is undocumented and unofficial. If easyEnergy changes it, the site will show cached data until `normalise()` is updated.
- Prices are easyEnergy's published prices. They may differ from your invoice if your contract has different terms or if tax rates change.
- Tiers are relative to a two-day window, not to a long-term average. "Cheap" on an expensive day can still be expensive compared with last week.

## Install as an app

Voltariff is a Progressive Web App. In Chrome, Edge or Android, use **Install app** in the address bar or menu. On iPhone or iPad, use Share → **Add to Home Screen**. It then opens in its own window and works offline with the last prices it fetched.

## Accessibility

- **Keyboard:** Tab moves into the timeline. ←/→ moves one quarter, PageUp/PageDown moves one hour and Home/End jumps to either end.
- **Screen readers:** each bar has a full spoken label (day, time, price, tier), and a table view lists every price.
- **Motion and colour:** respects `prefers-reduced-motion` and `prefers-color-scheme`. Tiers are shown by pattern as well as colour.

## Disclaimer

Voltariff is unofficial and not affiliated with easyEnergy. Price data may be wrong, late or unavailable. Not financial advice.

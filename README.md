# RX Mapper

Plan rallycross venues and courses on satellite imagery, then share them with your board. It runs in any browser, so there's nothing to install.

**Live site:** https://kvance140.github.io/RXMapper/

## Build status

| Step | Mode | Status |
|---|---|---|
| 1 | Foundation + Location Setup (accounts, venues, sharing) | Done |
| 2 | Course Setup (path, cones, timing lights, trailers, grid, corner stations) | Done |
| 3 | Export (layer toggles, info box, high-res PNG/JPG/PDF) | Done |
| 4 | Simulation (run-time estimate, speed map, playback, vehicle compare) | Done |

## How it works

- **Hosting:** GitHub Pages serves the static files in this repo. There's no build step.
- **Accounts and data:** Firebase Auth (email/password) and Cloud Firestore on the free Spark plan. Access is enforced by [`firestore.rules`](firestore.rules):
  - New accounts start as **pending**. An admin approves or denies them under *Manage accounts*.
  - Venues and courses are **private** to their owner until published. Published ones can be viewed by anyone with the link, even without an account.
  - Only the owner, or an admin, can edit or delete.
- **Map:** Leaflet with Esri World Imagery. It's free and needs no API key. Place search and "address from map" use OpenStreetMap Nominatim.
- **Simulation:** a point-mass lap simulation (`js/sim/sim.js`). The path is resampled every 1 m; corner speed is limited to √(grip·g·R); a forward pass accelerates within power and traction (friction ellipse) and a backward pass brakes for each corner. The car launches from rest at the start gate and is timed from the start lights to the finish lights. Vehicle classes and surfaces are editable estimates, not measured data.
- **Units:** all distances are stored in meters and shown in feet/miles/acres (default) or meters/km/hectares.
- **Local test mode:** while `FIREBASE_CONFIG` in [`js/config.js`](js/config.js) is `null`, everything is saved in your browser only. The first account you create becomes an admin.

### Data model (Firestore)

```
users/{uid}      email, displayName, status (pending|approved|denied), role (user|admin), region (SCCA region #), createdAt
venues/{id}      name, address, contact {name, phone, email}, notes,
                 bounds {north, south, east, west}, region (SCCA region #), eventTypes [rallycross|autocross],
                 ownerId, ownerName, ownerRegion, published, createdAt, updatedAt
courses/{id}     venueId, ownerId, name, notes, eventTypes [], published, elements [], createdAt, updatedAt
```

Course `elements` (positions in lat/lng, lengths in meters, headings in compass degrees):

```
path      points [{lat, lng}], smooth
cone      lat, lng
pointer   lat, lng, heading
gate      lat, lng, heading, width (clear opening, default 8 ft)
start     gate fields + lightDistance (default 4 ft), lightOffset, lightSpread
finish    gate fields + lightDistance (default 1 ft), lightOffset, lightSpread
trailer   lat, lng, heading, length, width, timing (bool), registration (bool)
parking / grid / restricted   lat, lng, heading, length, width, label
station   lat, lng, label    (number is computed along the path from the start)
custom    lat, lng, label, color
```

### SCCA regions

`js/lib/regions.js` lists every SCCA region and the states it covers. It was built from scca.com's *Find Your Region* page: the region list by division, plus the "Area Regions" SCCA returns for a ZIP code in every 3-digit ZIP prefix. If SCCA adds or renames regions, that file needs regenerating.

## One-time Firebase setup

1. In the Firebase console, open your project.
2. **Security → Authentication → Get started**, then enable **Email/Password**.
3. **Databases & Storage → Firestore → Create database** (production mode, US location).
4. **Firestore → Rules:** replace the contents with [`firestore.rules`](firestore.rules), then **Publish**.
5. **Project Overview → + Add app → Web (`</>`)**. Copy the `firebaseConfig` values into `js/config.js`.
6. **Authentication → Settings → Authorized domains:** add `kvance140.github.io`.
7. Sign up on the site, then make yourself admin. In **Firestore → Data → users → (your account)**, set `status` to `approved` and `role` to `admin`. After that, approve everyone else from inside the app.

## Releasing changes

Before committing app changes, run:

```
python tools/stamp-version.py
```

It adds a version (`?v=...`) to every local JS/CSS link, so browsers never mix old cached files with new ones after a deploy.

## Run locally

Any static file server works. For example, from this folder:

```
python -m http.server 8000
```

Then open http://localhost:8000.

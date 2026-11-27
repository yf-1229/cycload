# Navigation OSRM fixtures

`nav-osrm-kanto.json` holds three real routing responses captured on 2026-11-27
from the FOSSGIS bike server (`https://routing.openstreetmap.de/routed-bike`)
for the `POST /api/nav/route` OSRM mode:

| key | request |
|---|---|
| `kichijoji` | Tokyo Station (35.6812, 139.7671) → Kichijoji (35.7043, 139.5796), 20.0km / 21.3km |
| `kawasaki` | Tokyo Station → Kawasaki (35.5310, 139.7030), 20.7km / 20.2km |
| `funabashi` | Tokyo Station → Funabashi (35.6940, 139.9830), 22.6km / 25.1km |

Only `distance`, `duration` and the route geometry are kept; the geometry is
decimated to 120 points per alternative (endpoints preserved, coordinates
rounded to 5 decimals) and `legs`/`steps`/`waypoints` are dropped so the file
stays small. It exists to prove the report-driven alternative selection on real
Kanto lines in `worker/navOsrm.test.js`; instruction conversion is tested with a
hand-written step payload.

Regenerate with `?alternatives=3&overview=full&geometries=geojson&steps=true`
and the same coordinates, then decimate. Data © OpenStreetMap contributors,
available under the Open Database License (ODbL).

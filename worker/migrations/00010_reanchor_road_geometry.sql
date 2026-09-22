-- Legacy road rows may predate geometry-derived map anchors. Repair only
-- well-formed two-point-or-longer geometries; malformed historical rows stay untouched.
WITH geometry_rows AS (
  SELECT id, CASE WHEN json_valid(road_geometry) THEN road_geometry END AS geometry
  FROM reports
  WHERE report_type = 'road' AND road_geometry IS NOT NULL
), anchors AS (
  SELECT
    id,
    CASE WHEN json_type(geometry) = 'array' THEN json_extract(geometry, '$[0][0]') ELSE json_extract(geometry, '$.points[0][0]') END AS start_lat,
    CASE WHEN json_type(geometry) = 'array' THEN json_extract(geometry, '$[0][1]') ELSE json_extract(geometry, '$.points[0][1]') END AS start_lng,
    CASE WHEN json_type(geometry) = 'array' THEN json_extract(geometry, '$[' || (json_array_length(geometry) - 1) || '][0]') ELSE json_extract(geometry, '$.points[' || (json_array_length(geometry, '$.points') - 1) || '][0]') END AS end_lat,
    CASE WHEN json_type(geometry) = 'array' THEN json_extract(geometry, '$[' || (json_array_length(geometry) - 1) || '][1]') ELSE json_extract(geometry, '$.points[' || (json_array_length(geometry, '$.points') - 1) || '][1]') END AS end_lng,
    CASE WHEN json_type(geometry) = 'array' THEN json_type(geometry, '$[0][0]') ELSE json_type(geometry, '$.points[0][0]') END AS start_lat_type,
    CASE WHEN json_type(geometry) = 'array' THEN json_type(geometry, '$[0][1]') ELSE json_type(geometry, '$.points[0][1]') END AS start_lng_type,
    CASE WHEN json_type(geometry) = 'array' THEN json_type(geometry, '$[' || (json_array_length(geometry) - 1) || '][0]') ELSE json_type(geometry, '$.points[' || (json_array_length(geometry, '$.points') - 1) || '][0]') END AS end_lat_type,
    CASE WHEN json_type(geometry) = 'array' THEN json_type(geometry, '$[' || (json_array_length(geometry) - 1) || '][1]') ELSE json_type(geometry, '$.points[' || (json_array_length(geometry, '$.points') - 1) || '][1]') END AS end_lng_type
  FROM geometry_rows
  WHERE (json_type(geometry) = 'array' AND json_array_length(geometry) >= 2)
    OR (json_type(geometry, '$.points') = 'array' AND json_array_length(geometry, '$.points') >= 2)
)
UPDATE reports
SET lat = (SELECT start_lat FROM anchors WHERE anchors.id = reports.id),
    lng = (SELECT start_lng FROM anchors WHERE anchors.id = reports.id),
    start_lat = (SELECT start_lat FROM anchors WHERE anchors.id = reports.id),
    start_lng = (SELECT start_lng FROM anchors WHERE anchors.id = reports.id),
    end_lat = (SELECT end_lat FROM anchors WHERE anchors.id = reports.id),
    end_lng = (SELECT end_lng FROM anchors WHERE anchors.id = reports.id)
WHERE id IN (
  SELECT id FROM anchors
  WHERE start_lat BETWEEN -90 AND 90 AND start_lng BETWEEN -180 AND 180
    AND end_lat BETWEEN -90 AND 90 AND end_lng BETWEEN -180 AND 180
    AND start_lat_type IN ('integer', 'real') AND start_lng_type IN ('integer', 'real')
    AND end_lat_type IN ('integer', 'real') AND end_lng_type IN ('integer', 'real')
);

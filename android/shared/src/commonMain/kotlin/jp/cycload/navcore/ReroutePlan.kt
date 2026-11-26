package jp.cycload.navcore

/**
 * Builds the from/vias/to triple for POST /api/nav/route (§4.1, §9). For an
 * externally supplied route the remaining waypoints are still authoritative, so
 * a reroute keeps them as vias instead of flattening the rest of the ride into
 * one straight leg. The destination is always the last waypoint.
 */
object ReroutePlan {
    data class Plan(val from: GeoPoint, val vias: List<GeoPoint>, val to: GeoPoint)

    /** App-calculated route: the rider only chose a destination. */
    fun appDestination(current: GeoPoint, destination: GeoPoint): Plan =
        Plan(from = current, vias = emptyList(), to = destination)

    /**
     * External route: drop the waypoints already behind the current position
     * on the original waypoint polyline. `current` itself becomes the new
     * departure, so a waypoint within 5m of it is not sent twice.
     */
    fun external(current: GeoPoint, waypoints: List<GeoPoint>): Plan {
        require(waypoints.size >= 2) { "a route needs at least two waypoints" }
        val destination = waypoints.last()
        val snap = RouteSnapper(waypoints).windowedSnap(current, nearAlong = null)
        val cumulative = cumulativeDistances(waypoints)
        val vias = ArrayList<GeoPoint>()
        for (index in 1 until waypoints.lastIndex) {
            val point = waypoints[index]
            // A waypoint within 5m of the current fix is the departure, not a
            // via; GraphHopper refuses duplicate consecutive points.
            if (cumulative[index] > snap.alongMeters + 5.0 && distanceMeters(current, point) > 5.0) {
                vias.add(point)
            }
        }
        return Plan(from = current, vias = vias, to = destination)
    }
}

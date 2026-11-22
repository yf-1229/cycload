package jp.cycload.navcore

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class RouteGeoJsonTest {
    @Test
    fun coordinatesAreLongitudeThenLatitude() {
        val json = RouteGeoJson.lineFeatureCollection(listOf(GeoPoint(35.0, 139.0), GeoPoint(35.1, 139.2)))
        val geometry = Json.parseToJsonElement(json).jsonObject["features"]!!.jsonArray[0]
            .jsonObject["geometry"]!!.jsonObject
        assertEquals("LineString", geometry["type"]!!.jsonPrimitive.content)
        val coordinates = geometry["coordinates"]!!.jsonArray
        assertEquals(139.0, coordinates[0].jsonArray[0].jsonPrimitive.double)
        assertEquals(35.0, coordinates[0].jsonArray[1].jsonPrimitive.double)
        assertEquals(139.2, coordinates[1].jsonArray[0].jsonPrimitive.double)
    }

    @Test
    fun fewerThanTwoPointsIsAnEmptyCollectionNotAnInvalidLine() {
        val empty = RouteGeoJson.lineFeatureCollection(listOf(GeoPoint(35.0, 139.0)))
        assertTrue(empty.contains("\"features\":[]"), empty)
        assertEquals(empty, RouteGeoJson.lineFeatureCollection(emptyList()))
    }

    @Test
    fun reportFeaturesAreSplitByDifficultyAndCarryTheirId() {
        val easy = RoadReport(
            id = "easy-1", difficulty = 0, reportType = "road", category = null, title = null,
            description = null, points = listOf(GeoPoint(35.0, 139.0), GeoPoint(35.001, 139.0)),
            confirmationCount = 1, lastConfirmedAt = null,
        )
        val blocked = easy.copy(id = "blocked\"1", difficulty = 4)
        val tapOnly = easy.copy(id = "tap-1", difficulty = 0, points = listOf(GeoPoint(35.0, 139.0)))
        val information = easy.copy(id = "info-1", reportType = "information")
        val reports = listOf(easy, blocked, tapOnly, information)

        val level0 = Json.parseToJsonElement(ReportGeoJson.featureCollection(reports, 0))
            .jsonObject["features"]!!.jsonArray
        // Only the drawable road report of that level: a one-point geometry and
        // an information report cannot be a line.
        assertEquals(1, level0.size)
        assertEquals("easy-1", level0[0].jsonObject["properties"]!!.jsonObject["id"]!!.jsonPrimitive.content)
        val coordinates = level0[0].jsonObject["geometry"]!!.jsonObject["coordinates"]!!.jsonArray
        assertEquals(139.0, coordinates[0].jsonArray[0].jsonPrimitive.double)

        val level4 = Json.parseToJsonElement(ReportGeoJson.featureCollection(reports, 4))
            .jsonObject["features"]!!.jsonArray
        assertEquals(1, level4.size)
        // A quote in an id must not break the JSON, which the parse would throw on.
        assertEquals("blocked\"1", level4[0].jsonObject["properties"]!!.jsonObject["id"]!!.jsonPrimitive.content)
        assertEquals(0, Json.parseToJsonElement(ReportGeoJson.featureCollection(reports, 2))
            .jsonObject["features"]!!.jsonArray.size)
    }

    @Test
    fun aPointFeatureCarriesTheSameOrderAndItsOwnType() {
        val json = RouteGeoJson.pointFeatureCollection(GeoPoint(35.681236, 139.767125))
        val geometry = Json.parseToJsonElement(json).jsonObject["features"]!!.jsonArray[0]
            .jsonObject["geometry"]!!.jsonObject
        assertEquals("Point", geometry["type"]!!.jsonPrimitive.content)
        assertEquals(139.767125, geometry["coordinates"]!!.jsonArray[0].jsonPrimitive.double)
        assertEquals(35.681236, geometry["coordinates"]!!.jsonArray[1].jsonPrimitive.double)
    }
}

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
    fun aPointFeatureCarriesTheSameOrderAndItsOwnType() {
        val json = RouteGeoJson.pointFeatureCollection(GeoPoint(35.681236, 139.767125))
        val geometry = Json.parseToJsonElement(json).jsonObject["features"]!!.jsonArray[0]
            .jsonObject["geometry"]!!.jsonObject
        assertEquals("Point", geometry["type"]!!.jsonPrimitive.content)
        assertEquals(139.767125, geometry["coordinates"]!!.jsonArray[0].jsonPrimitive.double)
        assertEquals(35.681236, geometry["coordinates"]!!.jsonArray[1].jsonPrimitive.double)
    }
}

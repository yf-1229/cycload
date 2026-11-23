package jp.cycload.navcore

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class TilePrefetchTest {
    @Test
    fun theThreeThousandAndFirstTileIsNeverSelected() {
        val planned = (0 until 3_001).map { TilePrefetch.TileKey(12, it, 0) }
        val selection = TilePrefetch.select(planned)
        assertEquals(3_000, selection.tiles.size)
        assertEquals(1, selection.dropped)
        assertEquals(3_000, selection.tiles.last().x + 1)
    }

    @Test
    fun theThirdTwentyMegabyteTileStopsAtTheFiftyMegabyteBudget() {
        val budget = ByteBudget()
        assertEquals(20_000_000, budget.reserve(20_000_000))
        assertEquals(20_000_000, budget.reserve(20_000_000))
        // Two tiles fit; the third is cut off exactly at the remaining 10MB and
        // the fetch must stop rather than ask for tile four.
        assertEquals(10_000_000, budget.reserve(20_000_000))
        assertTrue(budget.exhausted)
        assertEquals(50_000_000, budget.used)
        assertEquals(0, budget.reserve(1))
        assertEquals(50_000_000, budget.used)
    }

    @Test
    fun batchesNeverExceedFourParallelRequests() {
        val tiles = (0 until 10).map { TilePrefetch.TileKey(13, it, 1) }
        val batches = TilePrefetch.batches(tiles)
        assertTrue(batches.all { it.size <= TilePrefetch.MAX_CONCURRENCY })
        assertEquals(4, batches.first().size)
        assertEquals(10, batches.flatten().size)
        assertEquals(tiles, batches.flatten())
    }

    @Test
    fun routeTilesAreUniqueAndCoverEveryZoom() {
        val route = listOf(GeoPoint(35.6812, 139.7671), GeoPoint(35.6900, 139.7800))
        val tiles = TilePrefetch.routeTiles(route)
        assertTrue(tiles.isNotEmpty())
        assertEquals(tiles.size, tiles.distinct().size)
        assertEquals(TilePrefetch.ZOOMS.toList(), tiles.map { it.zoom }.distinct().sorted())
    }
}

class MapConfigTest {
    @Test
    fun healthStyleUrlIsUsedWhenPresent() {
        val body = """{"ok":true,"features":{"map_style_url":"https://tiles.example.com/style.json"}}"""
        assertEquals("https://tiles.example.com/style.json", MapConfig.styleUrlFromHealth(body))
    }

    @Test
    fun malformedOrInsecureHealthFallsBack() {
        assertEquals(null, MapConfig.styleUrlFromHealth(null))
        assertEquals(null, MapConfig.styleUrlFromHealth("not json"))
        assertEquals(null, MapConfig.styleUrlFromHealth("""{"ok":true}"""))
        assertEquals(null, MapConfig.styleUrlFromHealth("""{"features":{"map_style_url":"http://tiles.example.com/style.json"}}"""))
    }

    @Test
    fun tileTemplateComesFromTheStyleThenTileJson() {
        val style = """{"sources":{"openmaptiles":{"type":"vector","url":"https://tiles.openfreemap.org/planet"}}}"""
        val tileJson = """{"tiles":["https://tiles.openfreemap.org/planet/20261115_080022_pt/{z}/{x}/{y}.pbf"]}"""
        assertEquals("https://tiles.openfreemap.org/planet", TileSource.tileJsonUrl(style))
        assertEquals("https://tiles.openfreemap.org/planet/20261115_080022_pt/{z}/{x}/{y}.pbf", TileSource.tileTemplate(tileJson))
        assertEquals(null, TileSource.tileTemplate("""{"tiles":["http://insecure/{z}/{x}/{y}.pbf"]}"""))
        assertFalse(TileSource.tileTemplate(tileJson)!!.isEmpty())
    }

    @Test
    fun selfHostedStyleWithDirectTilesIsUsableWithoutTileJson() {
        val style = """{"sources":{"cycload":{"type":"vector","tiles":["https://tiles.example.com/{z}/{x}/{y}.pbf"]}}}"""
        assertEquals("https://tiles.example.com/{z}/{x}/{y}.pbf", TileSource.tileTemplateFromStyle(style))
        assertEquals(null, TileSource.tileTemplateFromStyle("""{"sources":{"raster":{"type":"raster","tiles":["https://tiles.example.com/{z}/{x}/{y}.png"]}}}"""))
    }
}

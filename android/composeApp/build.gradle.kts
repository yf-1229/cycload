import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// Both are overridable per build (-PcycloadApiEndpoint=… / -PcycloadMapStyleUrl=…).
// The endpoint is the same Worker the web app talks to; the style is the vector
// style the web prototype already uses. OSM's own tiles are not permitted for
// app use (design spec §2), so the style URL is configuration, not a constant.
val cycloadApiEndpoint: String = (findProperty("cycloadApiEndpoint") as String?) ?: "https://cycload.branchead.com"
val cycloadMapStyleUrl: String = (findProperty("cycloadMapStyleUrl") as String?) ?: "https://tiles.openfreemap.org/styles/liberty"

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

android {
    namespace = "jp.cycload.navapp"
    compileSdk = 35

    defaultConfig {
        applicationId = "jp.cycload.navapp"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"

        buildConfigField("String", "API_ENDPOINT", "\"$cycloadApiEndpoint\"")
        buildConfigField("String", "MAP_STYLE_URL", "\"$cycloadMapStyleUrl\"")
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }
}

dependencies {
    implementation(project(":shared"))
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.service)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.maplibre.android)
    implementation(libs.play.services.location)
    implementation(libs.okhttp)
}

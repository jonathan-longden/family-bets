plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "uk.telly"
    compileSdk = 34

    defaultConfig {
        applicationId = "uk.telly"
        minSdk = 21
        targetSdk = 34
        // The build workflow numbers each one, so Android can tell new from old.
        val build = (findProperty("tellyBuild") as String?)?.toInt() ?: 1
        versionCode = build
        versionName = "1.$build"
    }

    // Named outright: left to itself, the plugin looks in a folder that varies
    // from machine to machine and makes a new key when it finds none.
    System.getenv("TELLY_KEYSTORE")?.let { path ->
        signingConfigs.getByName("debug") {
            storeFile = file(path)
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
        }
    }

    buildTypes {
        // Shops forbid an app updating itself, so only the direct copy does.
        debug { buildConfigField("boolean", "SELF_UPDATE", "true") }
        release {
            isMinifyEnabled = false
            buildConfigField("boolean", "SELF_UPDATE", "false")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }

    buildFeatures { compose = true; buildConfig = true }

    // Screens drawn off-device by the unit tests, into build/screens.
    testOptions.unitTests {
        isIncludeAndroidResources = true
        all {
            it.systemProperty("roborazzi.test.record", "true")
            it.systemProperty("robolectric.pixelCopyRenderMode", "hardware")
        }
    }

    // The playlist and Xtream logic lives in ../core, where it is plain Kotlin
    // and unit-tested without an emulator. The app compiles the same sources
    // rather than keeping a second copy of them.
    sourceSets {
        getByName("main") {
            java.srcDirs("src/main/kotlin", "../core/src/main/kotlin")
        }
    }

    packaging {
        resources.excludes += setOf("/META-INF/{AL2.0,LGPL2.1}")
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.09.03")
    implementation(composeBom)

    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-compose:1.9.2")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.6")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")

    implementation("androidx.media3:media3-exoplayer:1.4.1")
    implementation("androidx.media3:media3-exoplayer-hls:1.4.1")
    implementation("androidx.media3:media3-ui:1.4.1")

    implementation("io.coil-kt:coil-compose:2.7.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")

    // Tokens are kept in encrypted preferences rather than plain ones: a
    // rooted or backed-up device should not hand over a session.
    implementation("androidx.security:security-crypto:1.1.0-alpha06")

    testImplementation(composeBom)
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.13")
    testImplementation("io.github.takahirom.roborazzi:roborazzi:1.26.0")
    testImplementation("io.github.takahirom.roborazzi:roborazzi-compose:1.26.0")
    testImplementation("androidx.compose.ui:ui-test-junit4")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
}

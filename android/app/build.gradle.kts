plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Release builds pass -PappVersion=X.Y.Z (the scoreboard's tag). versionCode must only ever go up.
val appVersion = (findProperty("appVersion") as String?) ?: "0.2.0"
val appVersionCode = appVersion.split(".").map { it.toInt() }.let { (major, minor, patch) -> major * 10000 + minor * 100 + patch }

// The release key comes from the environment (CI secrets). It must never change: Android refuses an update signed
// with another key, and every TV would need the app uninstalled first.
val releaseKeystore = System.getenv("PIT_TV_KEYSTORE")?.takeIf { it.isNotBlank() }

android {
    namespace = "com.gnf.malaysiapb.pittv"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.gnf.malaysiapb.pittv"
        minSdk = 24
        targetSdk = 35
        versionCode = appVersionCode
        versionName = appVersion
    }

    signingConfigs {
        if (releaseKeystore != null) {
            create("release") {
                storeFile = file(releaseKeystore)
                storePassword = System.getenv("PIT_TV_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("PIT_TV_KEY_ALIAS")
                keyPassword = System.getenv("PIT_TV_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release")
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    testImplementation("junit:junit:4.13.2")
    // Real org.json for JVM tests; the Android stub throws.
    testImplementation("org.json:json:20240303")
}

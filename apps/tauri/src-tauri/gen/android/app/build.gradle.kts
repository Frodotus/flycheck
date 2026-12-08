import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

// One fixed key for every CI build, so each new APK installs over the last one: Android refuses an update
// signed with another key, and the runner's own debug key is new on every run. Given by CI's app-android
// job; a local build without it keeps the machine's debug key. The release bundle CI sends to Google Play
// (play-android) is signed with it too, as Play's upload key: Play App Signing re-signs what it delivers
// with Google's own key. A release build without it is unsigned, which Play refuses.
val flycheckKeystore = System.getenv("FLYCHECK_ANDROID_KEYSTORE")

android {
    compileSdk = 37
    namespace = "fi.flycheck.app"
    // The NDK Tauri builds the Rust library with (it requires NDK_HOME), not the version this Android Gradle
    // plugin defaults to, which is often not installed: without one, Gradle silently skips stripping the
    // library and extracting its symbols for Play.
    System.getenv("NDK_HOME")?.let { home ->
        ndkPath = home
        ndkVersion = Properties().apply { file("$home/source.properties").inputStream().use { load(it) } }
            .getProperty("Pkg.Revision")
    }
    signingConfigs {
        if (flycheckKeystore != null) {
            create("flycheck") {
                storeFile = file(flycheckKeystore)
                storePassword = System.getenv("FLYCHECK_ANDROID_KEYSTORE_PASSWORD")
                keyAlias = "flycheck"
                keyPassword = System.getenv("FLYCHECK_ANDROID_KEYSTORE_PASSWORD")
                storeType = "PKCS12"
            }
        }
    }
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "fi.flycheck.app"
        minSdk = 24
        targetSdk = 37
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }
    buildTypes {
        getByName("debug") {
            if (flycheckKeystore != null) signingConfig = signingConfigs.getByName("flycheck")
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
        }
        getByName("release") {
            if (flycheckKeystore != null) signingConfig = signingConfigs.getByName("flycheck")
            // The Rust library's function names go into the bundle's metadata, not the installed app, so
            // Play shows a native crash with names instead of bare addresses.
            ndk {
                debugSymbolLevel = "SYMBOL_TABLE"
            }
            optimization {
               enable = true
            }
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        buildConfig = true
    }
}

// Debug builds keep the Rust library's symbols, for a native debugger. Per variant: a `packaging` block
// inside buildTypes { debug } would set it for release too, which then ships the library unstripped and
// gives Play no symbols to extract.
androidComponents {
    onVariants(selector().withBuildType("debug")) { variant ->
        variant.packaging.jniLibs.keepDebugSymbols.addAll(
            listOf("*/arm64-v8a/*.so", "*/armeabi-v7a/*.so", "*/x86/*.so", "*/x86_64/*.so")
        )
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = file("tauri.build.gradle.kts"))

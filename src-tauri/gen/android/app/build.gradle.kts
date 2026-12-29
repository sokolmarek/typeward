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

// Written by a workflow for test builds or by hand, never committed. Without it
// a release build comes out unsigned.
val keystoreProperties = Properties().apply {
    val propFile = rootProject.file("keystore.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

android {
    compileSdk = 37
    namespace = "com.typeward.app"
    // The NDK that built the Rust code. Without it Gradle looks for a version of
    // its own, and when that is missing it packs the library with its symbols.
    (System.getenv("NDK_HOME") ?: System.getenv("ANDROID_NDK_HOME"))?.let { ndk ->
        ndkPath = ndk
        ndkVersion = Properties().apply {
            file("$ndk/source.properties").inputStream().use { load(it) }
        }.getProperty("Pkg.Revision")
    }
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "com.typeward.app"
        // The oldest Android that still gets WebView updates.
        minSdk = 29
        // Not 37: from there Android blocks connections to the local network
        // until the user allows them, which would break a WebDAV server at home.
        targetSdk = 36
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }
    signingConfigs {
        if (keystoreProperties.containsKey("storeFile")) {
            create("release") {
                storeFile = file(keystoreProperties.getProperty("storeFile"))
                storePassword = keystoreProperties.getProperty("storePassword")
                keyAlias = keystoreProperties.getProperty("keyAlias")
                keyPassword = keystoreProperties.getProperty("keyPassword")
            }
        }
    }
    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".debug"
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
        }
        getByName("release") {
            signingConfig = signingConfigs.findByName("release")
            // For a release build that is tested beside the app from the store:
            // ORG_GRADLE_PROJECT_applicationIdSuffix=.debug
            applicationIdSuffix = providers.gradleProperty("applicationIdSuffix").orNull
            // Names in the crash reports of the Play Console. They travel in the
            // bundle, not to the tablets.
            ndk { debugSymbolLevel = "SYMBOL_TABLE" }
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
    packaging {
        // The Typst engine is a program, and only a file on disk can be started.
        jniLibs.useLegacyPackaging = true
    }
    buildFeatures {
        buildConfig = true
    }
}

// Not in the block of the build type: `packaging` there means that of the whole
// app, and the release would keep its symbols too.
androidComponents {
    onVariants(selector().withBuildType("debug")) {
        it.packaging.jniLibs.keepDebugSymbols.add("**/*.so")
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

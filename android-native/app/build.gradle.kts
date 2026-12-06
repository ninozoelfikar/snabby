plugins {
    id("com.android.application")
}

android {
    namespace = "com.kingutsman.snabby.snabby_android"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.kingutsman.snabby.snabby_android"
        minSdk = 24
        targetSdk = 35
        versionCode = 4
        versionName = "2.1.0"
    }

    buildFeatures {
        buildConfig = true
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
}

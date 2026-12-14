plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.compose.compiler)
}

android {
    namespace = "com.shiftproof"
    compileSdk = 37

    defaultConfig {
        applicationId = "com.shiftproof"
        minSdk = 26
        targetSdk = 37
        versionCode = 2
        versionName = "1.1"
        val server = providers.gradleProperty("shiftServer").orElse("http://localhost:8787").get()
        val cluster = providers.gradleProperty("shiftCluster").orElse("devnet").get()
        require(server == "http://localhost:8787" || server.matches(Regex("https://[A-Za-z0-9.-]+")))
        require(cluster in listOf("devnet", "mainnet")) { "shiftCluster must be devnet or mainnet" }
        buildConfigField("String", "SERVER", "\"$server\"")
        buildConfigField("String", "CLUSTER", "\"$cluster\"")

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    fun secret(name: String, env: String) =
        providers.gradleProperty(name).orElse(providers.environmentVariable(env)).orNull
    val keystore = secret("shiftKeystore", "SHIFT_KEYSTORE")
    if (keystore != null) signingConfigs.create("release") {
        storeFile = file(keystore)
        storePassword = secret("shiftKeystorePassword", "SHIFT_KEYSTORE_PASSWORD")
            ?: throw IllegalArgumentException("Set shiftKeystorePassword or SHIFT_KEYSTORE_PASSWORD")
        keyAlias = secret("shiftKeyAlias", "SHIFT_KEY_ALIAS") ?: "shiftproof"
        keyPassword = secret("shiftKeyPassword", "SHIFT_KEY_PASSWORD") ?: storePassword
    }
    buildTypes {
        release {
            signingConfig = signingConfigs.findByName("release")
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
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
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.multimult)
    implementation(libs.seeker.connect)
    implementation(libs.seeker.connect.compose)
    implementation("com.google.zxing:core:3.5.3")
    implementation("org.bouncycastle:bcprov-jdk18on:1.80")
    testImplementation(libs.junit)
    androidTestImplementation(platform(libs.androidx.compose.bom))
    androidTestImplementation(libs.androidx.compose.ui.test.junit4)
    androidTestImplementation(libs.androidx.espresso.core)
    androidTestImplementation(libs.androidx.junit)
    debugImplementation(libs.androidx.compose.ui.test.manifest)
    debugImplementation(libs.androidx.compose.ui.tooling)
}

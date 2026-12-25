import java.io.File
import java.security.MessageDigest
import java.util.Base64

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

/**
 * O GitHub so aceita texto: o icone e a fonte do Agent estao em base64, em blocos, na pasta
 * src/main/binarios-b64. Esta tarefa junta os blocos, confere a soma SHA-256 e cria os
 * recursos (drawable-nodpi para imagens, font para fontes) antes de compilar.
 */
abstract class DecodificarBinarios : DefaultTask() {
    @get:InputDirectory
    abstract val origem: DirectoryProperty

    @get:OutputDirectory
    abstract val destino: DirectoryProperty

    @TaskAction
    fun executar() {
        val saida = destino.get().asFile
        saida.deleteRecursively()
        saida.mkdirs()
        val raiz = origem.get().asFile
        val pastas = raiz.listFiles { f -> f.isDirectory }?.sortedBy { it.name } ?: emptyList()
        for (pasta in pastas) {
            val partes = pasta.listFiles { f -> f.isFile && f.name.startsWith("part-") }
                ?.sortedBy { it.name } ?: emptyList()
            val texto = partes.joinToString("") { it.readText() }.filter { !it.isWhitespace() }
            val bytes = Base64.getDecoder().decode(texto)
            val soma = MessageDigest.getInstance("SHA-256").digest(bytes)
                .joinToString("") { "%02x".format(it) }
            val esperado = File(raiz, pasta.name + ".sha256").readText().trim()
                .split(Regex("\\s+")).first()
            if (soma != esperado) {
                throw GradleException(
                    "Binario ${pasta.name} corrompido: soma $soma, esperado $esperado (${partes.size} blocos)."
                )
            }
            val tipo = if (pasta.name.endsWith(".otf") || pasta.name.endsWith(".ttf")) "font" else "drawable-nodpi"
            val alvo = File(saida, tipo)
            alvo.mkdirs()
            File(alvo, pasta.name).writeBytes(bytes)
        }
    }
}

val decodificarBinarios = tasks.register<DecodificarBinarios>("decodificarBinarios") {
    origem.set(layout.projectDirectory.dir("src/main/binarios-b64"))
    destino.set(layout.buildDirectory.dir("generated/res/binarios"))
}

androidComponents {
    onVariants { variant ->
        variant.sources.res?.addGeneratedSourceDirectory(decodificarBinarios, DecodificarBinarios::destino)
    }
}

android {
    namespace = "com.ursinhox.automation.agent"
    // 35 = Android 15. Ajuste para o SDK mais recente instalado no seu Android Studio
    // quando uma versao nova do Android for lancada (basta subir este numero).
    compileSdk = 35

    defaultConfig {
        applicationId = "com.ursinhox.automation.agent"
        // minSdk 24 = Android 7.0 (Nougat), conforme pedido.
        minSdk = 24
        // targetSdk = a versao mais recente suportada pelo compileSdk acima.
        targetSdk = 35
        versionCode = 7
        versionName = "0.5.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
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

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        viewBinding = true
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.constraintlayout:constraintlayout:2.1.4")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.4")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.14.1")
}

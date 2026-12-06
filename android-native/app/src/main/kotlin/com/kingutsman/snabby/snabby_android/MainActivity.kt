package com.kingutsman.snabby.snabby_android

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.ContentValues
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.view.Gravity
import android.view.View
import android.webkit.CookieManager
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class MainActivity : Activity() {

    companion object {
        private const val PREFS_NAME = "snabby_native_prefs"
        private const val KEY_LAST_URL = "last_url"
        private const val KEY_HOST_URL = "hostname_url"
        private const val KEY_TS_URL = "tailscale_url"
        private const val DISCOVERY_PORT = 4889
        private const val REQ_FILE_CHOOSER = 48881
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val ioPool = Executors.newCachedThreadPool()

    private lateinit var rootFrame: FrameLayout
    private lateinit var webView: WebView
    private lateinit var overlayLayout: LinearLayout
    private lateinit var statusText: TextView
    private lateinit var progressBar: ProgressBar
    private lateinit var retryBtn: Button
    private lateinit var manualBtn: Button

    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var activeBaseUrl: String? = null
    private var otaCheckedThisSession = false
    private var pendingShareIntent: Intent? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        buildUi()
        configureWebView()

        if (isShareIntent(intent)) {
            pendingShareIntent = intent
        }

        startAutoDiscovery()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (isShareIntent(intent)) {
            val base = activeBaseUrl
            if (base != null) {
                processShareIntent(intent, base)
            } else {
                pendingShareIntent = intent
                startAutoDiscovery()
            }
        }
    }

    private fun buildUi() {
        rootFrame = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#FFF4DC"))
        }

        webView = WebView(this).apply {
            visibility = View.INVISIBLE
        }
        rootFrame.addView(
            webView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )

        overlayLayout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(72, 72, 72, 72)
            setBackgroundColor(Color.parseColor("#FFF4DC"))
        }

        val logoView = ImageView(this).apply {
            setImageResource(R.mipmap.ic_launcher)
            val size = (88 * resources.displayMetrics.density).toInt()
            layoutParams = LinearLayout.LayoutParams(size, size).apply {
                bottomMargin = (20 * resources.displayMetrics.density).toInt()
            }
        }
        overlayLayout.addView(logoView)

        val titleView = TextView(this).apply {
            text = "Snabby"
            textSize = 26f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.parseColor("#1B1530"))
            gravity = Gravity.CENTER
        }
        overlayLayout.addView(titleView)

        statusText = TextView(this).apply {
            text = "Mencari PC Snabby di jaringan..."
            textSize = 14f
            setTextColor(Color.parseColor("#6A6382"))
            gravity = Gravity.CENTER
            setPadding(0, 18, 0, 28)
        }
        overlayLayout.addView(statusText)

        progressBar = ProgressBar(this)
        overlayLayout.addView(progressBar)

        retryBtn = makeStyledButton("Cari PC Otomatis", "#7A4DFF", "#FFFFFF").apply {
            visibility = View.GONE
            setOnClickListener { startAutoDiscovery() }
        }
        overlayLayout.addView(retryBtn)

        manualBtn = makeStyledButton("Masukkan Alamat Manual", "#FFFFFF", "#1B1530").apply {
            visibility = View.GONE
            setOnClickListener { showManualUrlDialog() }
        }
        overlayLayout.addView(manualBtn)

        rootFrame.addView(
            overlayLayout,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )
        setContentView(rootFrame)
    }

    private fun makeStyledButton(label: String, bgHex: String, textHex: String): Button {
        val density = resources.displayMetrics.density
        val bg = GradientDrawable().apply {
            setColor(Color.parseColor(bgHex))
            cornerRadius = 14f * density
            setStroke((2 * density).toInt(), Color.parseColor("#1B1530"))
        }
        return Button(this).apply {
            text = label
            isAllCaps = false
            textSize = 15f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.parseColor(textHex))
            background = bg
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                (48 * density).toInt()
            ).apply {
                topMargin = (12 * density).toInt()
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        val cookies = CookieManager.getInstance()
        cookies.setAcceptCookie(true)
        cookies.setAcceptThirdPartyCookies(webView, true)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = true
            allowContentAccess = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            useWideViewPort = true
            loadWithOverviewMode = true
            cacheMode = WebSettings.LOAD_DEFAULT
            userAgentString = "$userAgentString SnabbyAndroid/${BuildConfig.VERSION_NAME}"
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return false
                val base = activeBaseUrl
                if (base != null && url.startsWith(base)) {
                    return false
                }
                if (url.startsWith("http://") || url.startsWith("https://")) {
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                    } catch (_: Exception) {}
                    return true
                }
                return false
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                overlayLayout.visibility = View.GONE
                webView.visibility = View.VISIBLE
                CookieManager.getInstance().flush()
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                if (request?.isForMainFrame == true) {
                    showOfflineState("Koneksi ke PC terputus. Coba cari ulang PC Snabby.")
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                callback: ValueCallback<Array<Uri>>?,
                params: FileChooserParams?
            ): Boolean {
                filePathCallback?.onReceiveValue(null)
                filePathCallback = callback
                val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                }
                return try {
                    startActivityForResult(Intent.createChooser(intent, "Pilih file untuk dikirim"), REQ_FILE_CHOOSER)
                    true
                } catch (_: Exception) {
                    filePathCallback = null
                    false
                }
            }
        }

        webView.setDownloadListener { url, _, contentDisposition, mimeType, _ ->
            val guessed = URLUtil.guessFileName(url, contentDisposition, mimeType)
            downloadToSnabbyFolder(url, guessed, mimeType ?: "application/octet-stream")
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == REQ_FILE_CHOOSER) {
            val cb = filePathCallback
            filePathCallback = null
            if (cb != null) {
                val results = mutableListOf<Uri>()
                if (resultCode == RESULT_OK && data != null) {
                    val clip = data.clipData
                    if (clip != null) {
                        for (i in 0 until clip.itemCount) {
                            clip.getItemAt(i)?.uri?.let { results.add(it) }
                        }
                    } else {
                        data.data?.let { results.add(it) }
                    }
                }
                cb.onReceiveValue(if (results.isEmpty()) null else results.toTypedArray())
            }
            return
        }
        super.onActivityResult(requestCode, resultCode, data)
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (webView.visibility == View.VISIBLE && webView.canGoBack()) {
            webView.goBack()
        } else {
            super.onBackPressed()
        }
    }

    private fun startAutoDiscovery(manualUrl: String? = null) {
        mainHandler.post {
            overlayLayout.visibility = View.VISIBLE
            progressBar.visibility = View.VISIBLE
            retryBtn.visibility = View.GONE
            manualBtn.visibility = View.GONE
            statusText.text = if (manualUrl != null) {
                "Menghubungkan ke $manualUrl..."
            } else {
                "Mencari PC Snabby otomatis (Wi-Fi / Tailscale)..."
            }
        }

        ioPool.execute {
            val discovered = discoverServer(manualUrl)
            if (discovered == null) {
                mainHandler.post {
                    showOfflineState("PC Snabby tidak ditemukan. Pastikan PC menyala di Wi-Fi yang sama atau aktifkan Tailscale.")
                }
                return@execute
            }

            activeBaseUrl = discovered.baseUrl
            saveDiscoveredEndpoints(discovered)

            mainHandler.post {
                webView.loadUrl(discovered.baseUrl)
            }

            val share = pendingShareIntent
            if (share != null) {
                pendingShareIntent = null
                processShareIntent(share, discovered.baseUrl)
            }

            if (!otaCheckedThisSession) {
                otaCheckedThisSession = true
                checkOtaUpdate(discovered.baseUrl)
            }
        }
    }

    private fun showOfflineState(message: String) {
        overlayLayout.visibility = View.VISIBLE
        progressBar.visibility = View.GONE
        retryBtn.visibility = View.VISIBLE
        manualBtn.visibility = View.VISIBLE
        statusText.text = message
    }

    private fun showManualUrlDialog() {
        val prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
        val input = EditText(this).apply {
            setText(prefs.getString(KEY_LAST_URL, "http://192.168.8.101:4888"))
            setSingleLine(true)
        }
        AlertDialog.Builder(this)
            .setTitle("Alamat Server Snabby")
            .setMessage("Masukkan alamat IP LAN atau Tailscale PC (contoh: http://192.168.8.101:4888)")
            .setView(input)
            .setPositiveButton("Hubungkan") { _, _ ->
                val raw = input.text.toString().trim().trimEnd('/')
                if (raw.startsWith("http://") || raw.startsWith("https://")) {
                    startAutoDiscovery(raw)
                }
            }
            .setNegativeButton("Batal", null)
            .show()
    }

    private data class DiscoveredServer(
        val baseUrl: String,
        val hostnameUrl: String?,
        val tailscaleUrl: String?
    )

    private fun saveDiscoveredEndpoints(s: DiscoveredServer) {
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit().apply {
            putString(KEY_LAST_URL, s.baseUrl)
            if (!s.hostnameUrl.isNullOrBlank()) putString(KEY_HOST_URL, s.hostnameUrl)
            if (!s.tailscaleUrl.isNullOrBlank()) putString(KEY_TS_URL, s.tailscaleUrl)
            apply()
        }
    }

    private fun discoverServer(manualUrl: String?): DiscoveredServer? {
        if (!manualUrl.isNullOrBlank()) {
            return probeHttpEndpoint(manualUrl)
        }

        val prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
        val candidates = linkedSetOf<String>().apply {
            prefs.getString(KEY_LAST_URL, null)?.takeIf { it.isNotBlank() }?.let { add(it) }
            prefs.getString(KEY_HOST_URL, null)?.takeIf { it.isNotBlank() }?.let { add(it) }
            add("http://Jarvis.local:4888")
            prefs.getString(KEY_TS_URL, null)?.takeIf { it.isNotBlank() }?.let { add(it) }
            add("http://100.75.236.78:4888")
        }.toList()

        val found = AtomicReference<DiscoveredServer?>(null)
        val latch = CountDownLatch(1)

        // 1. UDP Broadcast Discovery (255.255.255.255 + subnet broadcast)
        ioPool.execute {
            val udpRes = discoverViaUdp()
            if (udpRes != null && found.compareAndSet(null, udpRes)) {
                latch.countDown()
            }
        }

        // 2. Parallel HTTP probe of saved/fallback URLs
        val remaining = AtomicReference(candidates.size)
        for (url in candidates) {
            ioPool.execute {
                val res = probeHttpEndpoint(url)
                if (res != null && found.compareAndSet(null, res)) {
                    latch.countDown()
                }
            }
        }

        latch.await(2600, TimeUnit.MILLISECONDS)
        return found.get()
    }

    private fun discoverViaUdp(): DiscoveredServer? {
        var socket: DatagramSocket? = null
        return try {
            socket = DatagramSocket()
            socket.broadcast = true
            socket.soTimeout = 1400
            val payload = "SNABBY_DISCOVER_V2".toByteArray(Charsets.UTF_8)

            val targets = linkedSetOf(InetAddress.getByName("255.255.255.255"))
            try {
                val ifaces = NetworkInterface.getNetworkInterfaces()
                while (ifaces.hasMoreElements()) {
                    val iface = ifaces.nextElement()
                    if (!iface.isUp || iface.isLoopback) continue
                    for (ia in iface.interfaceAddresses) {
                        val bcast = ia.broadcast
                        if (bcast is Inet4Address) targets.add(bcast)
                    }
                }
            } catch (_: Exception) {}

            for (addr in targets) {
                try {
                    socket.send(DatagramPacket(payload, payload.size, addr, DISCOVERY_PORT))
                } catch (_: Exception) {}
            }

            val buf = ByteArray(2048)
            val pkt = DatagramPacket(buf, buf.size)
            socket.receive(pkt)
            val json = JSONObject(String(pkt.data, 0, pkt.length, Charsets.UTF_8))
            if (json.optString("service") == "snabby") {
                val ip = pkt.address.hostAddress ?: return null
                val port = json.optInt("port", 4888)
                DiscoveredServer(
                    baseUrl = "http://$ip:$port",
                    hostnameUrl = json.optString("hostnameUrl", "").ifBlank { null },
                    tailscaleUrl = json.optString("tailscaleUrl", "").ifBlank { null }
                )
            } else null
        } catch (_: Exception) {
            null
        } finally {
            socket?.close()
        }
    }

    private fun probeHttpEndpoint(baseUrl: String): DiscoveredServer? {
        val clean = baseUrl.trimEnd('/')
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL("$clean/api/discover").openConnection() as HttpURLConnection).apply {
                connectTimeout = 1800
                readTimeout = 1800
                requestMethod = "GET"
            }
            if (conn.responseCode == 200) {
                val body = conn.inputStream.bufferedReader().use { it.readText() }
                val json = JSONObject(body)
                if (json.optString("service") == "snabby") {
                    DiscoveredServer(
                        baseUrl = clean,
                        hostnameUrl = json.optString("hostnameUrl", "").ifBlank { null },
                        tailscaleUrl = json.optString("tailscaleUrl", "").ifBlank { null }
                    )
                } else null
            } else null
        } catch (_: Exception) {
            null
        } finally {
            conn?.disconnect()
        }
    }

    // ==================== DIGISMARTDECK-STYLE OTA AUTO-UPDATE ====================

    private fun checkOtaUpdate(baseUrl: String) {
        var conn: HttpURLConnection? = null
        try {
            conn = (URL("$baseUrl/api/apk/latest").openConnection() as HttpURLConnection).apply {
                connectTimeout = 4000
                readTimeout = 4000
            }
            if (conn.responseCode != 200) return
            val json = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
            if (!json.optBoolean("available", false)) return
            val remoteCode = json.optInt("versionCode", 0)
            val remoteVersion = json.optString("version", "")
            val expectedSha = json.optString("sha256", "").lowercase()
            if (remoteCode > BuildConfig.VERSION_CODE) {
                mainHandler.post {
                    Toast.makeText(
                        this,
                        "Pembaruan Snabby v$remoteVersion tersedia, mengunduh otomatis...",
                        Toast.LENGTH_LONG
                    ).show()
                }
                downloadAndPromptOta("$baseUrl/api/apk/download", expectedSha)
            }
        } catch (_: Exception) {
        } finally {
            conn?.disconnect()
        }
    }

    private fun downloadAndPromptOta(downloadUrl: String, expectedSha: String) {
        var conn: HttpURLConnection? = null
        try {
            val otaDir = File(cacheDir, "ota").apply { mkdirs() }
            val apkFile = File(otaDir, "snabby-update.apk")
            conn = (URL(downloadUrl).openConnection() as HttpURLConnection).apply {
                connectTimeout = 10000
                readTimeout = 30000
            }
            if (conn.responseCode != 200) return
            val md = MessageDigest.getInstance("SHA-256")
            conn.inputStream.use { input ->
                FileOutputStream(apkFile).use { out ->
                    val buf = ByteArray(16384)
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        out.write(buf, 0, n)
                        md.update(buf, 0, n)
                    }
                }
            }
            if (expectedSha.isNotEmpty()) {
                val actualSha = md.digest().joinToString("") { "%02x".format(it) }
                if (actualSha != expectedSha) {
                    apkFile.delete()
                    return
                }
            }
            mainHandler.post { promptInstallApk(apkFile) }
        } catch (_: Exception) {
        } finally {
            conn?.disconnect()
        }
    }

    private fun promptInstallApk(apkFile: File) {
        try {
            val apkUri = FileProvider.getUriForFile(
                this,
                "${BuildConfig.APPLICATION_ID}.fileprovider",
                apkFile
            )
            val installIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(apkUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            startActivity(installIntent)
        } catch (_: Exception) {
            Toast.makeText(this, "Gagal membuka installer pembaruan Snabby.", Toast.LENGTH_SHORT).show()
        }
    }

    // ==================== NATIVE AUTO-DOWNLOAD TO Download/Snabby ====================

    private fun downloadToSnabbyFolder(url: String, rawFilename: String, mimeType: String) {
        val cookieHeader = CookieManager.getInstance().getCookie(url)
        val safeName = rawFilename.replace(Regex("[\\\\/:*?\"<>|]"), "_").ifBlank { "snabby_file" }
        ioPool.execute {
            var conn: HttpURLConnection? = null
            try {
                conn = (URL(url).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 10000
                    readTimeout = 60000
                    if (!cookieHeader.isNullOrBlank()) setRequestProperty("Cookie", cookieHeader)
                }
                if (conn.responseCode !in 200..299) {
                    throw IllegalStateException("HTTP ${conn.responseCode}")
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                        put(MediaStore.Downloads.MIME_TYPE, mimeType)
                        put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Snabby")
                        put(MediaStore.Downloads.IS_PENDING, 1)
                    }
                    val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                        ?: throw IllegalStateException("MediaStore error")
                    contentResolver.openOutputStream(uri)?.use { out ->
                        conn.inputStream.use { it.copyTo(out) }
                    }
                    values.clear()
                    values.put(MediaStore.Downloads.IS_PENDING, 0)
                    contentResolver.update(uri, values, null, null)
                } else {
                    @Suppress("DEPRECATION")
                    val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "Snabby")
                    dir.mkdirs()
                    FileOutputStream(File(dir, safeName)).use { out ->
                        conn.inputStream.use { it.copyTo(out) }
                    }
                }
                mainHandler.post {
                    Toast.makeText(this, "Tersimpan di Download/Snabby/$safeName", Toast.LENGTH_SHORT).show()
                }
            } catch (_: Exception) {
                mainHandler.post {
                    Toast.makeText(this, "Gagal menyimpan $safeName", Toast.LENGTH_SHORT).show()
                }
            } finally {
                conn?.disconnect()
            }
        }
    }

    // ==================== ANDROID SHARE SHEET DIRECT UPLOAD ====================

    private fun isShareIntent(intent: Intent?): Boolean {
        val action = intent?.action ?: return false
        return action == Intent.ACTION_SEND || action == Intent.ACTION_SEND_MULTIPLE
    }

    private fun processShareIntent(intent: Intent, baseUrl: String) {
        val uris = mutableListOf<Uri>()
        var sharedText: String? = null

        if (intent.action == Intent.ACTION_SEND) {
            val streamUri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                @Suppress("DEPRECATION")
                intent.getParcelableExtra(Intent.EXTRA_STREAM)
            }
            if (streamUri != null) uris.add(streamUri)
            else sharedText = intent.getStringExtra(Intent.EXTRA_TEXT)
        } else if (intent.action == Intent.ACTION_SEND_MULTIPLE) {
            val list = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                @Suppress("DEPRECATION")
                intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
            }
            if (list != null) uris.addAll(list)
        }

        val cookieHeader = CookieManager.getInstance().getCookie(baseUrl)

        ioPool.execute {
            try {
                if (!sharedText.isNullOrBlank()) {
                    val payload = JSONObject().apply {
                        put("kind", "text")
                        put("text", sharedText.trim())
                        put("senderId", "android-share")
                        put("senderName", Build.MODEL ?: "Android")
                        put("receiverId", "broadcast")
                        put("receiverName", "Semua Perangkat")
                    }
                    postJson("$baseUrl/api/transfers/init", payload, cookieHeader)
                    mainHandler.post {
                        Toast.makeText(this, "Teks dikirim ke Snabby PC!", Toast.LENGTH_SHORT).show()
                    }
                    return@execute
                }

                if (uris.isEmpty()) return@execute
                mainHandler.post {
                    Toast.makeText(this, "Mengirim ${uris.size} file ke Snabby PC...", Toast.LENGTH_SHORT).show()
                }

                val filesJson = JSONArray()
                val fileInfos = mutableListOf<Triple<Uri, String, Long>>()
                for (uri in uris) {
                    val (name, size) = queryUriMeta(uri)
                    val mime = contentResolver.getType(uri) ?: "application/octet-stream"
                    filesJson.put(JSONObject().apply {
                        put("name", name)
                        put("size", size)
                        put("type", mime)
                    })
                    fileInfos.add(Triple(uri, name, size))
                }

                val initPayload = JSONObject().apply {
                    put("kind", "file")
                    put("senderId", "android-share")
                    put("senderName", Build.MODEL ?: "Android")
                    put("receiverId", "broadcast")
                    put("receiverName", "Semua Perangkat")
                    put("files", filesJson)
                }

                val initResp = postJson("$baseUrl/api/transfers/init", initPayload, cookieHeader)
                val transfers = initResp.getJSONArray("transfers")
                for (i in 0 until transfers.length()) {
                    val tid = transfers.getJSONObject(i).getString("id")
                    val (uri, _, size) = fileInfos[i]
                    uploadUriStream("$baseUrl/api/transfers/$tid/upload", uri, size, cookieHeader)
                }
                mainHandler.post {
                    Toast.makeText(this, "${uris.size} file berhasil dikirim ke Snabby PC!", Toast.LENGTH_LONG).show()
                }
            } catch (_: Exception) {
                mainHandler.post {
                    Toast.makeText(this, "Gagal mengirim file dari Share Sheet.", Toast.LENGTH_SHORT).show()
                }
            }
        }
    }

    private fun queryUriMeta(uri: Uri): Pair<String, Long> {
        var name = "shared_${System.currentTimeMillis()}"
        var size = 0L
        contentResolver.query(uri, null, null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val nIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (nIdx >= 0) name = cursor.getString(nIdx) ?: name
                if (sIdx >= 0) size = cursor.getLong(sIdx)
            }
        }
        return Pair(name, size)
    }

    private fun postJson(urlStr: String, body: JSONObject, cookie: String?): JSONObject {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 10000
            readTimeout = 15000
            setRequestProperty("Content-Type", "application/json")
            if (!cookie.isNullOrBlank()) setRequestProperty("Cookie", cookie)
        }
        try {
            conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val respText = conn.inputStream.bufferedReader().use { it.readText() }
            return JSONObject(respText)
        } finally {
            conn.disconnect()
        }
    }

    private fun uploadUriStream(urlStr: String, uri: Uri, size: Long, cookie: String?) {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 15000
            readTimeout = 120000
            setRequestProperty("Content-Type", "application/octet-stream")
            if (!cookie.isNullOrBlank()) setRequestProperty("Cookie", cookie)
            if (size > 0) setFixedLengthStreamingMode(size) else setChunkedStreamingMode(65536)
        }
        try {
            contentResolver.openInputStream(uri)?.use { input ->
                conn.outputStream.use { out ->
                    input.copyTo(out, 65536)
                }
            }
            if (conn.responseCode !in 200..299) {
                throw IllegalStateException("Upload failed ${conn.responseCode}")
            }
        } finally {
            conn.disconnect()
        }
    }
}

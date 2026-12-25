package com.mancave.mediaswarm;

import android.annotation.SuppressLint;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.appcompat.app.AppCompatActivity;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends AppCompatActivity {
    private WebView webView;
    private LocalStreamServer server;
    private SwarmEngine engine;
    private final ExecutorService httpPool = Executors.newCachedThreadPool();
    private volatile String pendingIntentJson = null;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        server = new LocalStreamServer(this);
        try { server.start(); } catch (Exception ignored) {}
        engine = new SwarmEngine(this, server);
        engine.start();

        webView = new WebView(this);
        webView.setBackgroundColor(0xFF1B1230);
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setMediaPlaybackRequiresUserGesture(false);
        ws.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        ws.setAllowFileAccess(true);
        ws.setDatabaseEnabled(true);
        ws.setUserAgentString("Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36");

        webView.addJavascriptInterface(new Bridge(), "AndroidSwarm");
        webView.setWebViewClient(new WebViewClient());
        webView.setWebChromeClient(new WebChromeClient());
        setContentView(webView);

        captureIntent(getIntent());
        webView.loadUrl(server.getAppUrl());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        captureIntent(intent);
        if (pendingIntentJson != null && webView != null) {
            final String payload = pendingIntentJson;
            pendingIntentJson = null;
            runOnUiThread(() -> webView.evaluateJavascript(
                    "window.__onAndroidIntent && window.__onAndroidIntent(" + JSONObject.quote(payload) + ");", null));
        }
    }

    private void captureIntent(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return;
        Uri data = intent.getData();
        if (data == null) return;
        try {
            JSONObject obj = new JSONObject();
            String scheme = data.getScheme() != null ? data.getScheme().toLowerCase() : "";
            if ("magnet".equals(scheme)) {
                obj.put("kind", "magnet");
                obj.put("target", data.toString());
            } else {
                String mime = intent.getType() != null ? intent.getType() : getContentResolver().getType(data);
                String pathStr = data.toString();
                if ((mime != null && mime.contains("bittorrent")) || pathStr.toLowerCase().endsWith(".torrent")) {
                    try (InputStream is = getContentResolver().openInputStream(data)) {
                        if (is != null) {
                            byte[] raw = readAllBytes(is);
                            obj.put("kind", "torrent");
                            obj.put("name", data.getLastPathSegment() != null ? data.getLastPathSegment() : "download.torrent");
                            obj.put("base64", Base64.encodeToString(raw, Base64.NO_WRAP));
                        }
                    }
                } else {
                    // Copy/stage content URI into local cache and stream via LocalStreamServer
                    String name = data.getLastPathSegment() != null ? new File(data.getLastPathSegment()).getName() : "media.mp4";
                    File staged = new File(getCacheDir(), "opened-" + System.currentTimeMillis() + "-" + name.replaceAll("[^a-zA-Z0-9._-]", "_"));
                    try (InputStream is = getContentResolver().openInputStream(data);
                         FileOutputStream fos = new FileOutputStream(staged)) {
                        if (is != null) {
                            byte[] buf = new byte[65536];
                            int n;
                            while ((n = is.read(buf)) != -1) fos.write(buf, 0, n);
                        }
                    }
                    String url = server.registerFile(staged, staged.length(), null);
                    obj.put("kind", "media");
                    obj.put("name", name.replaceFirst("\\.[^.]+$", ""));
                    obj.put("mediaKind", (mime != null && mime.startsWith("audio/")) || "audio".equals(SwarmEngine.kindOf(name)) ? "audio" : "video");
                    obj.put("streamUrl", url);
                }
            }
            if (obj.has("kind")) pendingIntentJson = obj.toString();
        } catch (Exception ignored) {}
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (webView != null) {
            webView.evaluateJavascript("window.__onAndroidBack ? window.__onAndroidBack() : false", value -> {
                if (!"true".equals(value)) super.onBackPressed();
            });
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        try { stopService(new Intent(this, SwarmService.class)); } catch (Exception ignored) {}
        engine.stop();
        server.stop();
        httpPool.shutdownNow();
    }

    private void applyFullscreen(boolean full, boolean landscape) {
        runOnUiThread(() -> {
            setRequestedOrientation(full && landscape
                    ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                    : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                WindowInsetsController c = getWindow().getInsetsController();
                if (c != null) {
                    if (full) {
                        c.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                        c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                    } else {
                        c.show(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                    }
                }
            } else {
                int flags = full
                        ? (View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY)
                        : View.SYSTEM_UI_FLAG_VISIBLE;
                getWindow().getDecorView().setSystemUiVisibility(flags);
            }
        });
    }

    private void startForegroundIfActive(String title, String text) {
        try {
            Intent svc = new Intent(this, SwarmService.class);
            svc.putExtra("title", title);
            svc.putExtra("text", text);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(svc);
            else startService(svc);
        } catch (Exception ignored) {}
    }

    private static byte[] readAllBytes(InputStream is) throws Exception {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = is.read(buf)) != -1) baos.write(buf, 0, n);
        return baos.toByteArray();
    }

    public class Bridge {
        /**
         * Async CORS-free HTTP fetch executed on a Java background thread.
         * Delivers result to window.__httpCallback(reqId, jsonResult).
         */
        @JavascriptInterface
        public void httpFetch(String reqId, String reqJson) {
            httpPool.execute(() -> {
                JSONObject res = new JSONObject();
                try {
                    JSONObject req = new JSONObject(reqJson);
                    String urlStr = req.getString("url");
                    String method = req.optString("method", "GET");
                    String body = req.optString("body", null);
                    int timeout = req.optInt("timeout", 18000);

                    HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
                    conn.setRequestMethod(method);
                    conn.setConnectTimeout(timeout);
                    conn.setReadTimeout(timeout);
                    conn.setInstanceFollowRedirects(true);
                    conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36");
                    JSONObject headers = req.optJSONObject("headers");
                    if (headers != null) {
                        Iterator<String> keys = headers.keys();
                        while (keys.hasNext()) {
                            String k = keys.next();
                            conn.setRequestProperty(k, headers.optString(k));
                        }
                    }
                    if (body != null && ("POST".equalsIgnoreCase(method) || "PUT".equalsIgnoreCase(method))) {
                        conn.setDoOutput(true);
                        try (OutputStream os = conn.getOutputStream()) {
                            os.write(body.getBytes(StandardCharsets.UTF_8));
                        }
                    }
                    int code = conn.getResponseCode();
                    InputStream stream = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                    String text = stream != null ? new String(readAllBytes(stream), StandardCharsets.UTF_8) : "";
                    res.put("ok", code >= 200 && code < 300);
                    res.put("status", code);
                    res.put("contentType", conn.getContentType() != null ? conn.getContentType() : "");
                    res.put("finalUrl", conn.getURL().toString());
                    res.put("text", text);
                } catch (Exception e) {
                    try {
                        res.put("ok", false);
                        res.put("status", 0);
                        res.put("error", e.getMessage() != null ? e.getMessage() : "Network error");
                    } catch (Exception ignored) {}
                }
                final String payload = res.toString();
                runOnUiThread(() -> webView.evaluateJavascript(
                        "window.__httpCallback && window.__httpCallback(" + JSONObject.quote(reqId) + "," + JSONObject.quote(payload) + ");", null));
            });
        }

        @JavascriptInterface
        public String addMagnet(String magnetUri, String title, String type, boolean temporary) {
            try {
                startForegroundIfActive("Media Swarm", temporary ? ("Streaming " + title) : ("Downloading " + title));
                return engine.addMagnet(magnetUri, title, type, temporary).toString();
            } catch (Exception e) {
                return "{\"error\":" + JSONObject.quote(e.getMessage() != null ? e.getMessage() : "Failed") + "}";
            }
        }

        @JavascriptInterface
        public String addTorrentBase64(String base64, String title, String type, boolean temporary) {
            try {
                startForegroundIfActive("Media Swarm", temporary ? ("Streaming " + title) : ("Downloading " + title));
                return engine.addTorrentBase64(base64, title, type, temporary).toString();
            } catch (Exception e) {
                return "{\"error\":" + JSONObject.quote(e.getMessage() != null ? e.getMessage() : "Failed") + "}";
            }
        }

        @JavascriptInterface
        public String listDownloads() {
            return engine.listDownloads().toString();
        }

        @JavascriptInterface
        public String statusOf(String infoHash) {
            try { return engine.statusOf(infoHash).toString(); }
            catch (Exception e) { return "{\"error\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}"; }
        }

        @JavascriptInterface
        public void prioritizeFile(String infoHash, int fileIndex) {
            engine.prioritizeFile(infoHash, fileIndex);
        }

        @JavascriptInterface
        public void pauseTorrent(String infoHash) { engine.pause(infoHash); }

        @JavascriptInterface
        public void resumeTorrent(String infoHash) { engine.resume(infoHash); }

        @JavascriptInterface
        public void removeTorrent(String infoHash, boolean deleteFiles) { engine.remove(infoHash, deleteFiles); }

        @JavascriptInterface
        public void cleanupTempTorrent(String infoHash) { engine.cleanupTemporary(infoHash); }

        @JavascriptInterface
        public String scanLibrary() { return engine.scanLibrary().toString(); }

        @JavascriptInterface
        public String getStoragePath() { return engine.getLibraryRoot().getAbsolutePath(); }

        @JavascriptInterface
        public void applySettings(String settingsJson) {
            try { engine.applySettings(new JSONObject(settingsJson)); } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public void setFullscreen(boolean full, boolean landscape) { applyFullscreen(full, landscape); }

        @JavascriptInterface
        public void openExternal(String url) {
            try {
                Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                startActivity(i);
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public String consumePendingIntent() {
            String p = pendingIntentJson;
            pendingIntentJson = null;
            return p != null ? p : "";
        }
    }
}

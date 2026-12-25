package com.mancave.mediaswarm;

import android.content.Context;
import android.content.res.AssetManager;

import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Localhost-only HTTP/1.1 server serving:
 * 1. Bundled mobile UI assets at /app/<path> (giving WebView a clean http://127.0.0.1 origin for ES modules & Web Audio).
 * 2. Local & streaming torrent files at /media/<token>/<name> with full HTTP Range (206) & CORS headers.
 */
public class LocalStreamServer {
    private static final SecureRandom RNG = new SecureRandom();
    private final Context context;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final Map<String, StreamTarget> targets = new ConcurrentHashMap<>();
    private ServerSocket serverSocket;
    private volatile boolean running = false;
    private int port = 0;

    public interface ReadyCheck {
        long availableBytes();
        boolean isFinished();
    }

    public static class StreamTarget {
        public final File file;
        public final long totalLength;
        public final String mime;
        public final ReadyCheck readyCheck;

        public StreamTarget(File file, long totalLength, String mime, ReadyCheck readyCheck) {
            this.file = file;
            this.totalLength = totalLength;
            this.mime = mime;
            this.readyCheck = readyCheck;
        }
    }

    public LocalStreamServer(Context context) {
        this.context = context.getApplicationContext();
    }

    public synchronized int start() throws IOException {
        if (running && port > 0) return port;
        serverSocket = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
        port = serverSocket.getLocalPort();
        running = true;
        pool.execute(() -> {
            while (running) {
                try {
                    Socket client = serverSocket.accept();
                    pool.execute(() -> handleClient(client));
                } catch (IOException ignored) {
                    if (!running) break;
                }
            }
        });
        return port;
    }

    public synchronized void stop() {
        running = false;
        try { if (serverSocket != null) serverSocket.close(); } catch (IOException ignored) {}
        pool.shutdownNow();
    }

    public int getPort() { return port; }

    public String getAppUrl() {
        return "http://127.0.0.1:" + port + "/app/index.html";
    }

    public String registerFile(File file, long totalLength, ReadyCheck readyCheck) {
        byte[] raw = new byte[16];
        RNG.nextBytes(raw);
        StringBuilder sb = new StringBuilder(32);
        for (byte b : raw) sb.append(String.format("%02x", b));
        String token = sb.toString();
        String mime = mimeOf(file.getName());
        targets.put(token, new StreamTarget(file, totalLength > 0 ? totalLength : file.length(), mime, readyCheck));
        return "http://127.0.0.1:" + port + "/media/" + token + "/" + encodeSegment(file.getName());
    }

    public void unregisterToken(String token) {
        if (token != null) targets.remove(token);
    }

    private void handleClient(Socket socket) {
        try (Socket s = socket) {
            s.setSoTimeout(30000);
            BufferedReader reader = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.ISO_8859_1));
            OutputStream out = s.getOutputStream();
            String requestLine = reader.readLine();
            if (requestLine == null || requestLine.isEmpty()) return;
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0].toUpperCase(Locale.US);
            String rawPath = parts[1].split("\\?", 2)[0];

            String rangeHeader = null;
            String line;
            while ((line = reader.readLine()) != null && !line.isEmpty()) {
                int idx = line.indexOf(':');
                if (idx > 0 && line.substring(0, idx).trim().equalsIgnoreCase("Range")) {
                    rangeHeader = line.substring(idx + 1).trim();
                }
            }

            if (method.equals("OPTIONS")) {
                writeHeaders(out, "204 No Content", "text/plain", 0, null);
                out.flush();
                return;
            }
            if (!method.equals("GET") && !method.equals("HEAD")) {
                writeSimple(out, "405 Method Not Allowed", "Method Not Allowed");
                return;
            }

            if (rawPath.startsWith("/app/")) {
                serveAsset(rawPath.substring(5), method.equals("HEAD"), out);
            } else if (rawPath.startsWith("/media/")) {
                String rest = rawPath.substring(7);
                int slash = rest.indexOf('/');
                String token = slash > 0 ? rest.substring(0, slash) : rest;
                serveMedia(token, rangeHeader, method.equals("HEAD"), out);
            } else {
                writeSimple(out, "404 Not Found", "Not Found");
            }
        } catch (Exception ignored) {
        }
    }

    private void serveAsset(String relPath, boolean headOnly, OutputStream out) throws IOException {
        String clean = URLDecoder.decode(relPath, "UTF-8").replace('\\', '/');
        if (clean.contains("..") || clean.startsWith("/")) {
            writeSimple(out, "403 Forbidden", "Forbidden");
            return;
        }
        if (clean.isEmpty()) clean = "index.html";
        AssetManager assets = context.getAssets();
        try (InputStream is = assets.open("www/" + clean)) {
            byte[] data = readAll(is);
            writeHeaders(out, "200 OK", mimeOf(clean), data.length, null);
            if (!headOnly) out.write(data);
            out.flush();
        } catch (IOException e) {
            writeSimple(out, "404 Not Found", "Asset not found: " + clean);
        }
    }

    private void serveMedia(String token, String rangeHeader, boolean headOnly, OutputStream out) throws IOException {
        StreamTarget target = targets.get(token);
        if (target == null) {
            writeSimple(out, "404 Not Found", "Stream expired");
            return;
        }
        // Wait briefly for the torrent file to be created on disk if just started
        long deadline = System.currentTimeMillis() + 25000;
        while (!target.file.exists() && System.currentTimeMillis() < deadline) {
            try { Thread.sleep(150); } catch (InterruptedException e) { return; }
        }
        if (!target.file.exists()) {
            writeSimple(out, "503 Service Unavailable", "Waiting for torrent peers");
            return;
        }

        long length = Math.max(target.totalLength, target.file.length());
        if (length <= 0) {
            writeSimple(out, "503 Service Unavailable", "Empty media stream");
            return;
        }

        long start = 0;
        long end = length - 1;
        boolean partial = false;
        if (rangeHeader != null && rangeHeader.startsWith("bytes=")) {
            String spec = rangeHeader.substring(6).split(",", 2)[0].trim();
            int dash = spec.indexOf('-');
            if (dash >= 0) {
                String sStart = spec.substring(0, dash).trim();
                String sEnd = spec.substring(dash + 1).trim();
                try {
                    if (!sStart.isEmpty()) {
                        start = Long.parseLong(sStart);
                        end = sEnd.isEmpty() ? length - 1 : Math.min(length - 1, Long.parseLong(sEnd));
                    } else if (!sEnd.isEmpty()) {
                        long suffix = Long.parseLong(sEnd);
                        start = Math.max(0, length - suffix);
                    }
                    partial = true;
                } catch (NumberFormatException ignored) {}
            }
        }
        if (start < 0 || start >= length || end < start) {
            String hdr = "HTTP/1.1 416 Range Not Satisfiable\r\n"
                    + "Content-Range: bytes */" + length + "\r\n"
                    + "Access-Control-Allow-Origin: *\r\n"
                    + "Connection: close\r\n\r\n";
            out.write(hdr.getBytes(StandardCharsets.ISO_8859_1));
            out.flush();
            return;
        }

        long contentLength = end - start + 1;
        String contentRange = partial ? ("bytes " + start + "-" + end + "/" + length) : null;
        writeHeaders(out, partial ? "206 Partial Content" : "200 OK", target.mime, contentLength, contentRange);
        out.flush();
        if (headOnly) return;

        try (RandomAccessFile raf = new RandomAccessFile(target.file, "r")) {
            long pos = start;
            byte[] buf = new byte[65536];
            long remaining = contentLength;
            while (remaining > 0 && running) {
                long fileLen = raf.length();
                if (pos >= fileLen) {
                    boolean done = target.readyCheck != null && target.readyCheck.isFinished();
                    if (done) break;
                    long waitEnd = System.currentTimeMillis() + 15000;
                    while (raf.length() <= pos && System.currentTimeMillis() < waitEnd && running) {
                        try { Thread.sleep(150); } catch (InterruptedException e) { return; }
                    }
                    if (raf.length() <= pos) break;
                }
                raf.seek(pos);
                int want = (int) Math.min(buf.length, remaining);
                int read = raf.read(buf, 0, want);
                if (read <= 0) break;
                out.write(buf, 0, read);
                pos += read;
                remaining -= read;
            }
            out.flush();
        }
    }

    private static void writeHeaders(OutputStream out, String status, String mime, long len, String contentRange) throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(status).append("\r\n");
        sb.append("Content-Type: ").append(mime).append("\r\n");
        sb.append("Content-Length: ").append(len).append("\r\n");
        sb.append("Accept-Ranges: bytes\r\n");
        sb.append("Cache-Control: no-store\r\n");
        sb.append("Access-Control-Allow-Origin: *\r\n");
        sb.append("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n");
        sb.append("Access-Control-Allow-Headers: Range\r\n");
        if (contentRange != null) sb.append("Content-Range: ").append(contentRange).append("\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.ISO_8859_1));
    }

    private static void writeSimple(OutputStream out, String status, String body) throws IOException {
        byte[] b = body.getBytes(StandardCharsets.UTF_8);
        writeHeaders(out, status, "text/plain; charset=utf-8", b.length, null);
        out.write(b);
        out.flush();
    }

    private static byte[] readAll(InputStream is) throws IOException {
        BufferedInputStream bis = new BufferedInputStream(is);
        byte[] buf = new byte[16384];
        java.io.ByteArrayOutputStream baos = new java.io.ByteArrayOutputStream();
        int n;
        while ((n = bis.read(buf)) != -1) baos.write(buf, 0, n);
        return baos.toByteArray();
    }

    private static String encodeSegment(String name) {
        return name.replace(" ", "%20").replace("#", "%23").replace("?", "%3F");
    }

    public static String mimeOf(String name) {
        String lower = name.toLowerCase(Locale.US);
        if (lower.endsWith(".html")) return "text/html; charset=utf-8";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "text/javascript; charset=utf-8";
        if (lower.endsWith(".css")) return "text/css; charset=utf-8";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".json")) return "application/json; charset=utf-8";
        if (lower.endsWith(".mp4") || lower.endsWith(".m4v")) return "video/mp4";
        if (lower.endsWith(".mkv")) return "video/x-matroska";
        if (lower.endsWith(".webm")) return "video/webm";
        if (lower.endsWith(".mov")) return "video/quicktime";
        if (lower.endsWith(".avi")) return "video/x-msvideo";
        if (lower.endsWith(".ts") || lower.endsWith(".m2ts")) return "video/mp2t";
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        if (lower.endsWith(".flac")) return "audio/flac";
        if (lower.endsWith(".m4a") || lower.endsWith(".aac")) return "audio/mp4";
        if (lower.endsWith(".ogg") || lower.endsWith(".opus")) return "audio/ogg";
        if (lower.endsWith(".wav")) return "audio/wav";
        if (lower.endsWith(".vtt")) return "text/vtt; charset=utf-8";
        if (lower.endsWith(".srt")) return "application/x-subrip; charset=utf-8";
        return "application/octet-stream";
    }
}

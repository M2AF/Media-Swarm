package com.mancave.mediaswarm;

import android.content.Context;
import android.os.Environment;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;
import org.libtorrent4j.FileStorage;
import org.libtorrent4j.Priority;
import org.libtorrent4j.SessionHandle;
import org.libtorrent4j.SessionManager;
import org.libtorrent4j.SessionParams;
import org.libtorrent4j.SettingsPack;
import org.libtorrent4j.Sha1Hash;
import org.libtorrent4j.TorrentFlags;
import org.libtorrent4j.TorrentHandle;
import org.libtorrent4j.TorrentInfo;
import org.libtorrent4j.TorrentStatus;
import org.libtorrent4j.swig.add_torrent_params;
import org.libtorrent4j.swig.error_code;
import org.libtorrent4j.swig.libtorrent;

import java.io.File;
import java.io.FileOutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Native Android BitTorrent engine powered by libtorrent4j.
 * Supports sequential streaming, permanent downloads into Movies/TV/Music folders,
 * optional .torrent file backup, temporary Play auto-cleanup, and local library scanning.
 */
public class SwarmEngine {
    private static final Set<String> VIDEO_EXTS = new HashSet<>(Arrays.asList(
            "mkv", "mp4", "m4v", "avi", "mov", "wmv", "flv", "webm", "ts", "m2ts", "mpg", "mpeg", "3gp"
    ));
    private static final Set<String> AUDIO_EXTS = new HashSet<>(Arrays.asList(
            "flac", "mp3", "m4a", "aac", "ogg", "opus", "wav", "wma", "alac", "ape", "aiff", "aif", "mka"
    ));

    private final Context context;
    private final LocalStreamServer server;
    private final SessionManager session = new SessionManager();
    private final Map<String, ManagedTorrent> managed = new ConcurrentHashMap<>();
    private final Map<String, String> fileUrls = new ConcurrentHashMap<>();
    private final File libraryRoot;
    private volatile boolean started = false;
    private volatile boolean saveTorrentFiles = true;
    private volatile boolean deleteAfterStream = true;

    public static class ManagedTorrent {
        public final String infoHash;
        public String name;
        public String type;
        public boolean temporary;
        public final File saveDir;
        public final long addedAt;

        public ManagedTorrent(String infoHash, String name, String type, boolean temporary, File saveDir) {
            this.infoHash = infoHash;
            this.name = name;
            this.type = type;
            this.temporary = temporary;
            this.saveDir = saveDir;
            this.addedAt = System.currentTimeMillis();
        }
    }

    public SwarmEngine(Context context, LocalStreamServer server) {
        this.context = context.getApplicationContext();
        this.server = server;
        File ext = this.context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        this.libraryRoot = new File(ext != null ? ext : this.context.getFilesDir(), "MediaSwarm");
        new File(libraryRoot, "Movies").mkdirs();
        new File(libraryRoot, "TV").mkdirs();
        new File(libraryRoot, "Music").mkdirs();
        new File(libraryRoot, "Torrent Files").mkdirs();
        new File(libraryRoot, ".temp-streams").mkdirs();
    }

    public synchronized void start() {
        if (started) return;
        SettingsPack sp = new SettingsPack();
        sp.setEnableDht(true);
        sp.anonymousMode(false);
        sp.connectionsLimit(120);
        session.start(new SessionParams(sp));
        started = true;
    }

    public synchronized void stop() {
        if (!started) return;
        try { session.stop(); } catch (Exception ignored) {}
        started = false;
    }

    public File getLibraryRoot() { return libraryRoot; }

    public void applySettings(JSONObject settings) {
        if (settings == null) return;
        saveTorrentFiles = settings.optBoolean("saveTorrentFiles", true);
        deleteAfterStream = settings.optBoolean("deleteAfterStream", true);
        if (started) {
            SettingsPack sp = new SettingsPack();
            int dl = settings.optInt("downloadLimit", 0);
            int ul = settings.optInt("uploadLimit", 0);
            sp.downloadRateLimit(Math.max(0, dl));
            sp.uploadRateLimit(Math.max(0, ul));
            try { session.applySettings(sp); } catch (Exception ignored) {}
        }
    }

    private File folderFor(String type, boolean temporary) {
        if (temporary && deleteAfterStream) return new File(libraryRoot, ".temp-streams");
        if ("movie".equals(type)) return new File(libraryRoot, "Movies");
        if ("tv".equals(type)) return new File(libraryRoot, "TV");
        if ("music".equals(type)) return new File(libraryRoot, "Music");
        return new File(libraryRoot, "Other");
    }

    public JSONObject addMagnet(String magnetUri, String title, String type, boolean temporary) throws Exception {
        start();
        error_code ec = new error_code();
        add_torrent_params p = libtorrent.parse_magnet_uri(magnetUri, ec);
        if (ec.value() != 0) throw new IllegalArgumentException("Invalid magnet link: " + ec.message());
        String hash = p.getInfo_hashes().getV1().to_hex().toLowerCase(Locale.US);
        File saveDir = folderFor(type, temporary);
        saveDir.mkdirs();

        TorrentHandle existing = session.find(Sha1Hash.parseHex(hash));
        if (existing == null || !existing.isValid()) {
            p.setSave_path(saveDir.getAbsolutePath());
            p.setFlags(p.getFlags().or_(TorrentFlags.SEQUENTIAL_DOWNLOAD));
            session.swig().async_add_torrent(p);
        }
        ManagedTorrent mt = managed.get(hash);
        if (mt == null) {
            mt = new ManagedTorrent(hash, (title != null && !title.isEmpty()) ? title : hash.substring(0, 12),
                    type != null ? type : "other", temporary, saveDir);
            managed.put(hash, mt);
        } else if (!temporary) {
            mt.temporary = false;
        }
        return statusOf(hash);
    }

    public JSONObject addTorrentBase64(String base64, String title, String type, boolean temporary) throws Exception {
        start();
        byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
        TorrentInfo ti = new TorrentInfo(bytes);
        String hash = ti.infoHash().toHex().toLowerCase(Locale.US);
        File saveDir = folderFor(type, temporary);
        saveDir.mkdirs();

        if (!temporary && saveTorrentFiles) {
            try {
                String safeName = ((title != null && !title.isEmpty()) ? title : ti.name()).replaceAll("[^a-zA-Z0-9._ -]", "_") + ".torrent";
                File copy = new File(new File(libraryRoot, "Torrent Files"), safeName);
                try (FileOutputStream fos = new FileOutputStream(copy)) { fos.write(bytes); }
            } catch (Exception ignored) {}
        }

        TorrentHandle existing = session.find(ti.infoHash());
        if (existing == null || !existing.isValid()) {
            session.download(ti, saveDir);
            TorrentHandle th = session.find(ti.infoHash());
            if (th != null && th.isValid()) th.setFlags(TorrentFlags.SEQUENTIAL_DOWNLOAD);
        }
        ManagedTorrent mt = managed.get(hash);
        if (mt == null) {
            mt = new ManagedTorrent(hash, (title != null && !title.isEmpty()) ? title : ti.name(),
                    type != null ? type : "other", temporary, saveDir);
            managed.put(hash, mt);
        } else if (!temporary) {
            mt.temporary = false;
        }
        return statusOf(hash);
    }

    public JSONObject statusOf(String hash) throws Exception {
        String key = hash.toLowerCase(Locale.US);
        ManagedTorrent mt = managed.get(key);
        JSONObject o = new JSONObject();
        o.put("infoHash", key);
        o.put("name", mt != null ? mt.name : key);
        o.put("type", mt != null ? mt.type : "other");
        o.put("temporary", mt != null && mt.temporary);
        o.put("added", mt != null ? mt.addedAt : System.currentTimeMillis());

        TorrentHandle th = started ? session.find(Sha1Hash.parseHex(key)) : null;
        if (th == null || !th.isValid()) {
            o.put("state", "metadata");
            o.put("progress", 0.0);
            o.put("downloaded", 0L);
            o.put("length", 0L);
            o.put("downloadSpeed", 0);
            o.put("uploadSpeed", 0);
            o.put("peers", 0);
            o.put("files", new JSONArray());
            return o;
        }

        TorrentStatus st = th.status();
        boolean paused = st.flags().and_(TorrentFlags.PAUSED).non_zero();
        String state = paused ? "paused" : st.isFinished() ? "seeding" : st.hasMetadata() ? "downloading" : "metadata";
        o.put("state", state);
        o.put("progress", st.progress());
        o.put("downloaded", st.totalDone());
        o.put("length", st.totalWanted());
        o.put("downloadSpeed", st.downloadRate());
        o.put("uploadSpeed", st.uploadRate());
        o.put("peers", st.numPeers());

        JSONArray filesArr = new JSONArray();
        if (st.hasMetadata()) {
            TorrentInfo ti = th.torrentFile();
            if (ti != null) {
                if (mt != null && (mt.name == null || mt.name.equals(key) || mt.name.length() == 12)) {
                    mt.name = ti.name();
                    o.put("name", mt.name);
                }
                FileStorage fs = ti.files();
                long[] fileProgress = th.fileProgress();
                for (int i = 0; i < fs.numFiles(); i++) {
                    String rel = fs.filePath(i);
                    long size = fs.fileSize(i);
                    String kind = kindOf(rel);
                    if (!"video".equals(kind) && !"audio".equals(kind)) continue;
                    File diskFile = new File(mt != null ? mt.saveDir : libraryRoot, rel);
                    String urlKey = key + ":" + i;
                    String streamUrl = fileUrls.get(urlKey);
                    if (streamUrl == null) {
                        final int fi = i;
                        streamUrl = server.registerFile(diskFile, size, new LocalStreamServer.ReadyCheck() {
                            @Override public long availableBytes() {
                                TorrentHandle h = session.find(Sha1Hash.parseHex(key));
                                if (h == null || !h.isValid()) return diskFile.length();
                                long[] fp = h.fileProgress();
                                return fi < fp.length ? fp[fi] : diskFile.length();
                            }
                            @Override public boolean isFinished() {
                                TorrentHandle h = session.find(Sha1Hash.parseHex(key));
                                return h == null || !h.isValid() || h.status().isFinished();
                            }
                        });
                        fileUrls.put(urlKey, streamUrl);
                    }
                    double prog = (size > 0 && i < fileProgress.length) ? ((double) fileProgress[i] / size) : 0.0;
                    JSONObject fObj = new JSONObject();
                    fObj.put("index", i);
                    fObj.put("name", new File(rel).getName());
                    fObj.put("path", rel);
                    fObj.put("length", size);
                    fObj.put("progress", Math.min(1.0, prog));
                    fObj.put("kind", kind);
                    fObj.put("streamUrl", streamUrl);
                    filesArr.put(fObj);
                }
            }
        }
        o.put("files", filesArr);
        return o;
    }

    public JSONArray listDownloads() {
        JSONArray arr = new JSONArray();
        for (String hash : managed.keySet()) {
            try { arr.put(statusOf(hash)); } catch (Exception ignored) {}
        }
        return arr;
    }

    public void prioritizeFile(String hash, int fileIndex) {
        if (!started) return;
        TorrentHandle th = session.find(Sha1Hash.parseHex(hash.toLowerCase(Locale.US)));
        if (th == null || !th.isValid() || !th.status().hasMetadata()) return;
        th.setFlags(TorrentFlags.SEQUENTIAL_DOWNLOAD);
        th.filePriority(fileIndex, Priority.TOP_PRIORITY);
    }

    public void pause(String hash) {
        if (!started) return;
        TorrentHandle th = session.find(Sha1Hash.parseHex(hash.toLowerCase(Locale.US)));
        if (th != null && th.isValid()) {
            th.unsetFlags(TorrentFlags.AUTO_MANAGED);
            th.pause();
        }
    }

    public void resume(String hash) {
        if (!started) return;
        TorrentHandle th = session.find(Sha1Hash.parseHex(hash.toLowerCase(Locale.US)));
        if (th != null && th.isValid()) {
            th.setFlags(TorrentFlags.AUTO_MANAGED);
            th.resume();
        }
    }

    public void remove(String hash, boolean deleteFiles) {
        String key = hash.toLowerCase(Locale.US);
        ManagedTorrent mt = managed.remove(key);
        if (started) {
            TorrentHandle th = session.find(Sha1Hash.parseHex(key));
            if (th != null && th.isValid()) {
                if (deleteFiles) session.remove(th, SessionHandle.DELETE_FILES);
                else session.remove(th);
            }
        }
        if (deleteFiles && mt != null && mt.temporary) {
            // Ensure temporary stream folder stays clean
            File tempDir = new File(libraryRoot, ".temp-streams");
            if (tempDir.exists() && managed.values().stream().noneMatch(m -> m.temporary)) {
                deleteRecursive(tempDir);
                tempDir.mkdirs();
            }
        }
    }

    public void cleanupTemporary(String hash) {
        if (!deleteAfterStream || hash == null) return;
        ManagedTorrent mt = managed.get(hash.toLowerCase(Locale.US));
        if (mt != null && mt.temporary) remove(hash, true);
    }

    public JSONArray scanLibrary() {
        JSONArray titles = new JSONArray();
        scanFolder(new File(libraryRoot, "Movies"), "movie", titles);
        scanFolder(new File(libraryRoot, "TV"), "tv", titles);
        scanFolder(new File(libraryRoot, "Music"), "music", titles);
        return titles;
    }

    private void scanFolder(File dir, String type, JSONArray out) {
        if (!dir.exists() || !dir.isDirectory()) return;
        List<File> files = new ArrayList<>();
        collectMedia(dir, files);
        files.sort((a, b) -> Long.compare(b.lastModified(), a.lastModified()));
        for (File f : files) {
            try {
                String key = "lib:" + f.getAbsolutePath();
                String url = fileUrls.get(key);
                if (url == null) {
                    url = server.registerFile(f, f.length(), null);
                    fileUrls.put(key, url);
                }
                JSONObject item = new JSONObject();
                item.put("id", "lib-" + Integer.toHexString(f.getAbsolutePath().hashCode()));
                item.put("title", stripExt(f.getName()));
                item.put("type", type);
                item.put("kind", kindOf(f.getName()));
                item.put("length", f.length());
                item.put("added", f.lastModified());
                item.put("streamUrl", url);
                out.put(item);
            } catch (Exception ignored) {}
        }
    }

    private void collectMedia(File dir, List<File> out) {
        File[] list = dir.listFiles();
        if (list == null) return;
        for (File f : list) {
            if (f.isDirectory()) collectMedia(f, out);
            else {
                String k = kindOf(f.getName());
                if ("video".equals(k) || "audio".equals(k)) out.add(f);
            }
        }
    }

    private static void deleteRecursive(File f) {
        if (f.isDirectory()) {
            File[] children = f.listFiles();
            if (children != null) for (File c : children) deleteRecursive(c);
        }
        f.delete();
    }

    private static String stripExt(String name) {
        int dot = name.lastIndexOf('.');
        return dot > 0 ? name.substring(0, dot) : name;
    }

    public static String kindOf(String name) {
        int dot = name.lastIndexOf('.');
        if (dot < 0 || dot == name.length() - 1) return "other";
        String ext = name.substring(dot + 1).toLowerCase(Locale.US);
        if (VIDEO_EXTS.contains(ext)) return "video";
        if (AUDIO_EXTS.contains(ext)) return "audio";
        return "other";
    }
}

package app.kora.jarvis;

import android.app.AppOpsManager;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStatsManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Process;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Mode occupé automatique : détecte qu'un jeu est au premier plan (accès « statistiques d'utilisation »)
 * et prévient le serveur (bail de 15 min renouvelé chaque minute, coupé 90 s après la fermeture du jeu).
 */
final class KoraGames {
    private KoraGames() { }

    static final String[][] CATALOG = {
        {"Free Fire", "com.dts.freefireth"}, {"Free Fire MAX", "com.dts.freefiremax"},
        {"PUBG Mobile", "com.tencent.ig"}, {"BGMI", "com.pubg.imobile"},
        {"Call of Duty Mobile", "com.activision.callofduty.shooter"}, {"Mobile Legends", "com.mobile.legends"},
        {"Brawl Stars", "com.supercell.brawlstars"}, {"Roblox", "com.roblox.client"},
        {"Minecraft", "com.mojang.minecraftpe"}, {"eFootball", "jp.konami.pesam"},
        {"Genshin Impact", "com.miHoYo.GenshinImpact"}, {"Clash Royale", "com.supercell.clashroyale"},
    };

    static boolean hasUsageAccess(Context ctx) {
        try {
            AppOpsManager ops = (AppOpsManager) ctx.getSystemService(Context.APP_OPS_SERVICE);
            return ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), ctx.getPackageName()) == AppOpsManager.MODE_ALLOWED;
        } catch (Exception e) { return false; }
    }

    static JSONArray catalog(Context ctx) {
        JSONArray out = new JSONArray();
        PackageManager pm = ctx.getPackageManager();
        for (String[] g : CATALOG) {
            boolean installed;
            try { pm.getPackageInfo(g[1], 0); installed = true; } catch (Exception e) { installed = false; }
            try { out.put(new JSONObject().put("name", g[0]).put("pkg", g[1]).put("installed", installed)); } catch (Exception ignored) { }
        }
        return out;
    }

    // ---- surveillance (un seul fil, lancé par KoraService)
    private static Thread worker;
    private static String foreground = "";
    private static long lastQuery = 0, lastBeat = 0, leftAt = 0;
    private static boolean told = false;

    static synchronized void start(Context appCtx) {
        if (worker != null && worker.isAlive()) return;
        worker = new Thread(() -> {
            while (!Thread.currentThread().isInterrupted()) {
                try { tick(appCtx); Thread.sleep(8000); } catch (InterruptedException e) { return; } catch (Exception ignored) { }
            }
        }, "kora-games");
        worker.setDaemon(true);
        worker.start();
    }

    private static void tick(Context ctx) {
        KoraPrefs p = new KoraPrefs(ctx);
        if (!p.autoGame() || !hasUsageAccess(ctx) || p.deviceToken().isEmpty()) { foreground = ""; told = false; return; }
        long now = System.currentTimeMillis();
        UsageStatsManager usm = (UsageStatsManager) ctx.getSystemService(Context.USAGE_STATS_SERVICE);
        if (usm == null) return;
        long from = lastQuery == 0 ? now - 60000 : lastQuery;
        UsageEvents ev = usm.queryEvents(from, now);
        UsageEvents.Event e = new UsageEvents.Event();
        while (ev.hasNextEvent()) {
            ev.getNextEvent(e);
            if (e.getEventType() == UsageEvents.Event.ACTIVITY_RESUMED) foreground = e.getPackageName();
            else if (e.getEventType() == UsageEvents.Event.ACTIVITY_PAUSED && e.getPackageName().equals(foreground)) foreground = "";
        }
        lastQuery = now;
        boolean inGame = false;
        JSONArray pkgs = p.gamePkgs();
        for (int i = 0; i < pkgs.length(); i++) if (pkgs.optString(i).equals(foreground)) inGame = true;
        if (inGame) {
            leftAt = 0;
            if (!told || now - lastBeat > 60000) {
                if (!told) p.log("Jeu détecté (" + foreground + ") : mode occupé activé automatiquement");
                if (KoraApi.busy(p, true)) { told = true; lastBeat = now; }
            }
        } else if (told) {
            if (leftAt == 0) leftAt = now;
            if (now - leftAt > 90000) {
                p.log("Jeu fermé : mode occupé automatique terminé");
                KoraApi.busy(p, false);
                told = false; leftAt = 0;
            }
        }
    }
}

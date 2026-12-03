package app.kora.jarvis;

import android.content.Context;
import android.content.pm.PackageManager;

/**
 * Catalogue des applications de messagerie que Kora sait gérer.
 * Une app est « compatible » si sa notification propose le bouton « Répondre » (RemoteInput).
 * Le nom (WhatsApp, SMS…) est celui utilisé dans la liste des contacts de l'interface.
 */
final class KoraApps {
    private KoraApps() { }

    static final class Entry {
        final String name;
        final String[] packages;
        Entry(String name, String... packages) { this.name = name; this.packages = packages; }
    }

    static final Entry[] CATALOG = {
        new Entry("WhatsApp", "com.whatsapp", "com.whatsapp.w4b"),
        new Entry("Messenger", "com.facebook.orca"),
        new Entry("Telegram", "org.telegram.messenger", "org.telegram.messenger.web"),
        new Entry("SMS", "com.google.android.apps.messaging", "com.android.mms", "com.samsung.android.messaging"),
        new Entry("Kalchat", "com.kalchat.app"),
    };

    /** Nom de l'application pour un package, ou null si Kora ne la gère pas. */
    static String nameOf(String pkg) {
        if (pkg == null) return null;
        for (Entry e : CATALOG) for (String p : e.packages) if (p.equals(pkg)) return e.name;
        return pkg.toLowerCase(java.util.Locale.ROOT).contains("kalchat") ? "Kalchat" : null;
    }

    /** L'une des applications de l'entrée est-elle installée ? (nécessite les <queries> du manifeste) */
    static boolean installed(Context ctx, Entry e) {
        PackageManager pm = ctx.getPackageManager();
        for (String p : e.packages) {
            try { pm.getPackageInfo(p, 0); return true; } catch (PackageManager.NameNotFoundException | RuntimeException ignored) { }
        }
        return false;
    }
}

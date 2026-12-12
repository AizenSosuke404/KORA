package app.kora.jarvis;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.content.Intent;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import java.util.HashMap;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Lit les notifications de messagerie et répond via le champ « Répondre » de la notification
 * (RemoteInput), uniquement pour les contacts autorisés et si la réponse automatique est activée.
 */
public class KoraNotificationListener extends NotificationListenerService {
    private final ExecutorService pool = Executors.newFixedThreadPool(2);
    private final Map<String, Long> seen = new HashMap<>();
    private KoraPrefs prefs;

    @Override public void onCreate() { super.onCreate(); prefs = new KoraPrefs(this); }
    @Override public void onDestroy() { pool.shutdownNow(); super.onDestroy(); }

    @Override public void onListenerConnected() {
        super.onListenerConnected();
        prefs.log("Écoute des notifications active · jeton appareil : " + (prefs.deviceToken().isEmpty() ? "ABSENT" : "ok")
                + " · réponse auto : " + (prefs.autoReply() ? "oui" : "NON") + " · contacts autorisés : " + prefs.contacts().length());
    }
    @Override public void onListenerDisconnected() { prefs.log("Écoute des notifications interrompue par Android"); super.onListenerDisconnected(); }

    /** Application surveillée -> nom utilisé dans la liste des contacts (null = non gérée). */
    static String appName(String pkg) { return KoraApps.nameOf(pkg); }

    @Override public void onNotificationPosted(StatusBarNotification sbn) {
        try { handle(sbn); } catch (Exception ignored) { }
    }

    private void handle(StatusBarNotification sbn) {
        String app = appName(sbn.getPackageName());
        if (app == null) return;
        Notification n = sbn.getNotification();
        if ((n.flags & Notification.FLAG_GROUP_SUMMARY) != 0) return;
        Bundle ex = n.extras;
        if (ex == null) return;

        String title = str(ex.getCharSequence(Notification.EXTRA_TITLE));
        String text = lastMessage(ex);
        if (title.isEmpty() || text.isEmpty()) return;
        if (!prefs.autoReply()) { prefs.log(app + " · « " + title + " » : ignoré, la réponse automatique est désactivée sur ce téléphone"); return; }
        if (!prefs.appEnabled(app)) { prefs.log(app + " · « " + title + " » : ignoré, " + app + " est désactivée dans Apps de messagerie"); return; }
        // On ne répond jamais dans les groupes (MessagingStyle : un titre de conversation n'existe que pour les groupes).
        if (ex.getBoolean(Notification.EXTRA_IS_GROUP_CONVERSATION, false) || ex.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE) != null) {
            prefs.log(app + " · « " + title + " » : ignoré (groupe)"); return;
        }
        if (!prefs.isAllowed(app, title)) {
            prefs.log(app + " · nom reçu « " + title + " » : aucun contact autorisé ne porte ce nom (" + prefs.contacts().length() + " autorisés au total)"); return;
        }

        Notification.Action reply = findReplyAction(n);
        if (reply == null) { prefs.log(app + " · « " + title + " » : la notification n'a pas de bouton Répondre"); return; }

        String key = sbn.getKey() + "|" + text.hashCode();
        long now = System.currentTimeMillis();
        synchronized (seen) {
            seen.values().removeIf(t -> now - t > 120000);
            if (seen.containsKey(key)) return;
            seen.put(key, now);
        }

        final Notification.Action action = reply;
        final String fTitle = title, fText = text;
        final JSONArray fHistory = history(ex);
        pool.execute(() -> {
            try {
                String answer = KoraApi.autoReply(prefs, app, fTitle, fText, fHistory);
                if (answer == null) return;
                sendReply(action, answer);
                prefs.log(app + " · réponse envoyée à « " + fTitle + " »");
            } catch (Exception e) {
                prefs.log(app + " · « " + fTitle + " » : erreur " + e.getClass().getSimpleName() + (e.getMessage() == null ? "" : " " + e.getMessage()));
            }
        });
    }

    /** Derniers messages visibles dans la notification (au plus 8) : [{from:"them"|"me", text}], du plus ancien au plus récent. */
    private static JSONArray history(Bundle ex) {
        JSONArray out = new JSONArray();
        try {
            android.os.Parcelable[] msgs = ex.getParcelableArray(Notification.EXTRA_MESSAGES);
            if (msgs == null) return out;
            for (int i = Math.max(0, msgs.length - 8); i < msgs.length; i++) {
                if (!(msgs[i] instanceof Bundle)) continue;
                Bundle b = (Bundle) msgs[i];
                String t = str(b.getCharSequence("text"));
                if (t.isEmpty()) continue;
                String who = str(b.getCharSequence("sender")).toLowerCase(java.util.Locale.ROOT);
                boolean me = who.equals("vous") || who.equals("you") || who.equals("moi") || who.equals("me");
                out.put(new JSONObject().put("from", me ? "me" : "them").put("text", t.length() > 300 ? t.substring(0, 300) : t));
            }
        } catch (Exception ignored) { }
        return out;
    }

    private static String str(CharSequence c) { return c == null ? "" : c.toString().trim(); }

    /** Dernier message du fil (MessagingStyle) ou texte simple. */
    private static String lastMessage(Bundle ex) {
        android.os.Parcelable[] msgs = ex.getParcelableArray(Notification.EXTRA_MESSAGES);
        if (msgs != null && msgs.length > 0 && msgs[msgs.length - 1] instanceof Bundle) {
            Bundle b = (Bundle) msgs[msgs.length - 1];
            String t = str(b.getCharSequence("text"));
            if (!t.isEmpty()) return t;
        }
        String big = str(ex.getCharSequence(Notification.EXTRA_BIG_TEXT));
        return big.isEmpty() ? str(ex.getCharSequence(Notification.EXTRA_TEXT)) : big;
    }

    private static Notification.Action findReplyAction(Notification n) {
        if (n.actions != null) for (Notification.Action a : n.actions) if (isReply(a)) return a;
        Notification.WearableExtender w = new Notification.WearableExtender(n);
        for (Notification.Action a : w.getActions()) if (isReply(a)) return a;
        return null;
    }

    private static boolean isReply(Notification.Action a) {
        return a != null && a.getRemoteInputs() != null && a.getRemoteInputs().length > 0 && a.actionIntent != null;
    }

    private void sendReply(Notification.Action action, String answer) throws PendingIntent.CanceledException {
        RemoteInput[] inputs = action.getRemoteInputs();
        Intent intent = new Intent();
        Bundle results = new Bundle();
        for (RemoteInput ri : inputs) results.putCharSequence(ri.getResultKey(), answer);
        RemoteInput.addResultsToIntent(inputs, intent, results);
        action.actionIntent.send(this, 0, intent);
    }
}

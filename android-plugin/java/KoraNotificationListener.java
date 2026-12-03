package app.kora.jarvis;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.content.Intent;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import java.util.HashMap;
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

    /** Application surveillée -> nom utilisé dans la liste des contacts (null = non gérée). */
    static String appName(String pkg) { return KoraApps.nameOf(pkg); }

    @Override public void onNotificationPosted(StatusBarNotification sbn) {
        try { handle(sbn); } catch (Exception ignored) { }
    }

    private void handle(StatusBarNotification sbn) {
        if (!prefs.autoReply()) return;
        String app = appName(sbn.getPackageName());
        if (app == null || !prefs.appEnabled(app)) return;
        Notification n = sbn.getNotification();
        if ((n.flags & Notification.FLAG_GROUP_SUMMARY) != 0) return;
        Bundle ex = n.extras;
        if (ex == null) return;

        String title = str(ex.getCharSequence(Notification.EXTRA_TITLE));
        String text = lastMessage(ex);
        if (title.isEmpty() || text.isEmpty()) return;
        // On ne répond jamais dans les groupes (MessagingStyle : un titre de conversation n'existe que pour les groupes).
        if (ex.getBoolean(Notification.EXTRA_IS_GROUP_CONVERSATION, false)) return;
        if (ex.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE) != null) return;
        if (!prefs.isAllowed(app, title)) return;

        Notification.Action reply = findReplyAction(n);
        if (reply == null) return;

        String key = sbn.getKey() + "|" + text.hashCode();
        long now = System.currentTimeMillis();
        synchronized (seen) {
            seen.values().removeIf(t -> now - t > 120000);
            if (seen.containsKey(key)) return;
            seen.put(key, now);
        }

        final Notification.Action action = reply;
        final String fTitle = title, fText = text;
        pool.execute(() -> {
            try {
                String answer = KoraApi.autoReply(prefs, app, fTitle, fText);
                if (answer == null) return;
                sendReply(action, answer);
            } catch (Exception ignored) { }
        });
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

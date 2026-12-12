package app.kora.jarvis;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Rappels de rendez-vous : une alarme (AlarmManager.setAlarmClock, sans autorisation spéciale) à l'heure dite
 * et une 30 minutes avant. La liste est gardée dans les préférences pour être reprogrammée après un redémarrage.
 */
final class KoraReminders {
    private KoraReminders() { }

    static final String CHANNEL = "kora_rdv";
    static final String ACTION = "app.kora.jarvis.REMINDER";

    static void notifyNow(Context ctx, String head, String text, int nid) {
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            if (Build.VERSION.SDK_INT >= 26) {
                NotificationChannel ch = new NotificationChannel(CHANNEL, "Rendez-vous Kora", NotificationManager.IMPORTANCE_HIGH);
                ch.setDescription("Rappels des rendez-vous pris par Kora");
                nm.createNotificationChannel(ch);
            }
            Intent open = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
            PendingIntent pi = open == null ? null : PendingIntent.getActivity(ctx, nid, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(ctx, CHANNEL) : new Notification.Builder(ctx);
            b.setSmallIcon(android.R.drawable.ic_lock_idle_alarm).setContentTitle(head).setContentText(text)
                    .setStyle(new Notification.BigTextStyle().bigText(text)).setAutoCancel(true).setCategory(Notification.CATEGORY_REMINDER);
            if (pi != null) b.setContentIntent(pi);
            nm.notify(nid, b.build());
        } catch (Exception ignored) { }
    }

    private static PendingIntent pending(Context ctx, int code, String title, boolean soon) {
        Intent i = new Intent(ctx, KoraReminderReceiver.class).setAction(ACTION).putExtra("title", title).putExtra("soon", soon).putExtra("nid", code);
        return PendingIntent.getBroadcast(ctx, code, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static int code(String id, boolean soon) { return (id.hashCode() & 0x3fffffff) * 2 + (soon ? 1 : 0); }

    private static void set(Context ctx, AlarmManager am, String id, long at, String title, boolean soon) {
        if (at <= System.currentTimeMillis()) return;
        PendingIntent show = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName()) == null ? null
                : PendingIntent.getActivity(ctx, 0, ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName()), PendingIntent.FLAG_IMMUTABLE);
        am.setAlarmClock(new AlarmManager.AlarmClockInfo(at, show), pending(ctx, code(id, soon), title, soon));
    }

    private static void cancel(Context ctx, AlarmManager am, String id, String title) {
        am.cancel(pending(ctx, code(id, false), title, false));
        am.cancel(pending(ctx, code(id, true), title, true));
    }

    /** Remplace tous les rappels par la liste reçue [{id, at, title}]. */
    static void sync(Context ctx, JSONArray items, KoraPrefs prefs) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        try {
            JSONArray old = prefs.reminders();
            for (int i = 0; i < old.length(); i++) { JSONObject o = old.getJSONObject(i); cancel(ctx, am, o.getString("id"), o.optString("title")); }
            for (int i = 0; i < items.length(); i++) {
                JSONObject o = items.getJSONObject(i);
                String id = o.getString("id"), title = o.optString("title", "Rendez-vous");
                long at = o.getLong("at");
                set(ctx, am, id, at, title, false);
                set(ctx, am, id, at - 30 * 60000L, title, true);
            }
            prefs.setReminders(items);
        } catch (Exception e) { prefs.log("Rappels : erreur " + e.getMessage()); }
    }

    /** Ajoute un seul rappel (rendez-vous confirmé directement par la réponse automatique). */
    static void add(Context ctx, KoraPrefs prefs, String id, long at, String title) {
        try {
            JSONArray list = prefs.reminders();
            list.put(new JSONObject().put("id", id).put("at", at).put("title", title));
            sync(ctx, list, prefs);
        } catch (Exception e) { prefs.log("Rappels : erreur " + e.getMessage()); }
    }

    /** Reprogramme après un redémarrage du téléphone. */
    static void restore(Context ctx, KoraPrefs prefs) {
        JSONArray list = prefs.reminders();
        JSONArray future = new JSONArray();
        try { for (int i = 0; i < list.length(); i++) if (list.getJSONObject(i).getLong("at") > System.currentTimeMillis()) future.put(list.getJSONObject(i)); } catch (Exception ignored) { }
        sync(ctx, future, prefs);
    }
}

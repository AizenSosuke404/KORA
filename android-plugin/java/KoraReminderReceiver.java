package app.kora.jarvis;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Reçoit l'alarme d'un rendez-vous et affiche la notification. */
public class KoraReminderReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context ctx, Intent i) {
        String title = i.getStringExtra("title");
        boolean soon = i.getBooleanExtra("soon", false);
        KoraReminders.notifyNow(ctx, soon ? "Dans 30 minutes" : "C'est l'heure", title == null ? "Rendez-vous" : title, i.getIntExtra("nid", 1));
    }
}

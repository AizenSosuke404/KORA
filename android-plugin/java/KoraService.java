package app.kora.jarvis;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.service.notification.NotificationListenerService;

/** Service de premier plan : garde le processus vivant pour que l'écoute des notifications ne soit pas coupée. */
public class KoraService extends Service {
    static final String CHANNEL = "kora_service";
    static final int ID = 4201;

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Kora en arrière-plan", NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        PendingIntent pi = PendingIntent.getActivity(this, 0,
                getPackageManager().getLaunchIntentForPackage(getPackageName()),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        b.setContentTitle("Kora est actif")
         .setContentText("À l'écoute de tes messages")
         .setSmallIcon(getApplicationInfo().icon)
         .setOngoing(true)
         .setContentIntent(pi);
        Notification n = b.build();
        if (Build.VERSION.SDK_INT >= 34) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(ID, n);

        // Demande à Android de (re)lier l'écoute des notifications si elle a été arrêtée
        if (Build.VERSION.SDK_INT >= 24) {
            try { NotificationListenerService.requestRebind(new ComponentName(this, KoraNotificationListener.class)); } catch (Exception ignored) { }
        }
        new Thread(() -> KoraApi.ping(new KoraPrefs(this))).start();
        KoraGames.start(getApplicationContext());
        return START_STICKY;
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}

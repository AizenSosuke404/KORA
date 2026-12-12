package app.kora.jarvis;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.provider.Settings;

/** Relance le service (et la bulle) après un redémarrage du téléphone si l'utilisateur l'avait activé. */
public class BootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context ctx, Intent intent) {
        if (!Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())) return;
        KoraPrefs p = new KoraPrefs(ctx);
        try { KoraReminders.restore(ctx, p); } catch (Exception ignored) { }
        try {
            if (p.serviceWanted()) {
                Intent s = new Intent(ctx, KoraService.class);
                if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(s); else ctx.startService(s);
            }
            if (p.overlayWanted() && Settings.canDrawOverlays(ctx)) ctx.startService(new Intent(ctx, OverlayService.class));
        } catch (Exception ignored) { }
    }
}

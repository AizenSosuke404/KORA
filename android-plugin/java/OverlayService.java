package app.kora.jarvis;

import android.app.Service;
import android.content.Intent;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.IBinder;
import android.provider.Settings;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.TextView;

/** Bulle flottante « K » : on la déplace au doigt, un appui ouvre Kora. */
public class OverlayService extends Service {
    private WindowManager wm;
    private View bubble;

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (bubble != null || !Settings.canDrawOverlays(this)) { if (bubble == null) stopSelf(); return START_STICKY; }
        wm = (WindowManager) getSystemService(WINDOW_SERVICE);
        float d = getResources().getDisplayMetrics().density;
        int size = (int) (52 * d);

        TextView v = new TextView(this);
        v.setText("K");
        v.setTextColor(0xFFFFFFFF);
        v.setTextSize(22);
        v.setGravity(Gravity.CENTER);
        v.setTypeface(null, android.graphics.Typeface.BOLD);
        GradientDrawable bg = new GradientDrawable(GradientDrawable.Orientation.TL_BR, new int[]{0xFF8B5CF6, 0xFF22D3EE});
        bg.setShape(GradientDrawable.OVAL);
        v.setBackground(bg);
        v.setElevation(8 * d);
        v.setContentDescription("Ouvrir Kora");

        int type = Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE;
        final WindowManager.LayoutParams lp = new WindowManager.LayoutParams(size, size, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS, PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP | Gravity.START;
        lp.x = 16; lp.y = (int) (220 * d);

        v.setOnTouchListener(new View.OnTouchListener() {
            int sx, sy; float tx, ty; boolean moved;
            @Override public boolean onTouch(View view, MotionEvent e) {
                switch (e.getAction()) {
                    case MotionEvent.ACTION_DOWN: sx = lp.x; sy = lp.y; tx = e.getRawX(); ty = e.getRawY(); moved = false; return true;
                    case MotionEvent.ACTION_MOVE:
                        float dx = e.getRawX() - tx, dy = e.getRawY() - ty;
                        if (Math.abs(dx) > 10 || Math.abs(dy) > 10) moved = true;
                        lp.x = sx + (int) dx; lp.y = sy + (int) dy;
                        wm.updateViewLayout(view, lp); return true;
                    case MotionEvent.ACTION_UP:
                        if (!moved) {
                            Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
                            if (open != null) { open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); startActivity(open); }
                        }
                        return true;
                    default: return false;
                }
            }
        });
        bubble = v;
        wm.addView(bubble, lp);
        return START_STICKY;
    }

    @Override public void onDestroy() {
        if (bubble != null && wm != null) { try { wm.removeView(bubble); } catch (Exception ignored) { } bubble = null; }
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}

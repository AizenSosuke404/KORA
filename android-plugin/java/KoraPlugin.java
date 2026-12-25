package app.kora.jarvis;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.ContactsContract;
import android.provider.Settings;
import android.speech.RecognizerIntent;
import androidx.activity.result.ActivityResult;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/** Pont entre l'interface web de Kora et les fonctions Android (voir frontend/js/native.js). */
@CapacitorPlugin(name = "Kora")
public class KoraPlugin extends Plugin {

    private KoraPrefs prefs() { return new KoraPrefs(getContext()); }

    private boolean granted(String perm) {
        return ContextCompat.checkSelfPermission(getContext(), perm) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean notificationAccess() {
        String flat = Settings.Secure.getString(getContext().getContentResolver(), "enabled_notification_listeners");
        if (flat == null) return false;
        String me = new ComponentName(getContext(), KoraNotificationListener.class).flattenToString();
        for (String s : flat.split(":")) if (s.equals(me)) return true;
        return false;
    }

    private boolean serviceRunning() {
        android.app.ActivityManager am = (android.app.ActivityManager) getContext().getSystemService(Context.ACTIVITY_SERVICE);
        for (android.app.ActivityManager.RunningServiceInfo i : am.getRunningServices(Integer.MAX_VALUE)) {
            if (KoraService.class.getName().equals(i.service.getClassName())) return true;
        }
        return false;
    }

    @PluginMethod
    public void status(PluginCall call) {
        KoraPrefs p = prefs();
        JSObject r = new JSObject();
        r.put("notificationAccess", notificationAccess());
        r.put("overlay", Settings.canDrawOverlays(getContext()));
        r.put("contacts", granted(Manifest.permission.READ_CONTACTS));
        r.put("microphone", granted(Manifest.permission.RECORD_AUDIO));
        r.put("postNotifications", Build.VERSION.SDK_INT < 33 || granted(Manifest.permission.POST_NOTIFICATIONS));
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        r.put("batteryUnrestricted", pm.isIgnoringBatteryOptimizations(getContext().getPackageName()));
        r.put("serviceRunning", serviceRunning());
        r.put("overlayEnabled", p.overlayWanted());
        r.put("deviceLinked", !p.deviceToken().isEmpty());
        r.put("usageAccess", KoraGames.hasUsageAccess(getContext()));
        call.resolve(r);
    }

    private void open(PluginCall call, Intent i) {
        try { i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); getContext().startActivity(i); call.resolve(); }
        catch (Exception e) { call.reject("Impossible d'ouvrir les paramètres : " + e.getMessage()); }
    }

    @PluginMethod public void openNotificationAccess(PluginCall call) { open(call, new Intent("android.settings.ACTION_NOTIFICATION_LISTENER_SETTINGS")); }
    @PluginMethod public void openOverlaySettings(PluginCall call) {
        open(call, new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getContext().getPackageName())));
    }
    @PluginMethod public void openBatterySettings(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getContext().getPackageName()));
        open(call, i);
    }
    @PluginMethod public void openAppSettings(PluginCall call) {
        open(call, new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName())));
    }

    private void ask(PluginCall call, String perm) {
        if (granted(perm)) { call.resolve(); return; }
        ActivityCompat.requestPermissions(getActivity(), new String[]{perm}, 4242);
        call.resolve(); // l'interface relit status() au retour
    }
    @PluginMethod public void requestContacts(PluginCall call) { ask(call, Manifest.permission.READ_CONTACTS); }
    @PluginMethod public void requestMicrophone(PluginCall call) { ask(call, Manifest.permission.RECORD_AUDIO); }
    @PluginMethod public void requestPostNotifications(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33) { call.resolve(); return; }
        ask(call, Manifest.permission.POST_NOTIFICATIONS);
    }

    // ---- service d'arrière-plan & bulle
    @PluginMethod
    public void startService(PluginCall call) {
        try {
            prefs().setServiceWanted(true);
            Intent s = new Intent(getContext(), KoraService.class);
            if (Build.VERSION.SDK_INT >= 26) getContext().startForegroundService(s); else getContext().startService(s);
            call.resolve();
        } catch (Exception e) { call.reject("Service non démarré : " + e.getMessage()); }
    }

    @PluginMethod
    public void stopService(PluginCall call) {
        prefs().setServiceWanted(false);
        getContext().stopService(new Intent(getContext(), KoraService.class));
        call.resolve();
    }

    @PluginMethod
    public void setOverlay(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        if (on && !Settings.canDrawOverlays(getContext())) { call.reject("Autorisation de superposition manquante"); return; }
        prefs().setOverlayWanted(on);
        Intent i = new Intent(getContext(), OverlayService.class);
        if (on) getContext().startService(i); else getContext().stopService(i);
        call.resolve();
    }

    // ---- configuration poussée par l'interface
    @PluginMethod
    public void syncConfig(PluginCall call) {
        try {
            JSArray arr = call.getArray("contacts");
            JSONArray contacts = null;
            if (arr != null) {
                contacts = new JSONArray();
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject c = arr.getJSONObject(i);
                    contacts.put(new JSONObject().put("name", c.optString("name")).put("app", c.optString("app")).put("phone", c.optString("phone")));
                }
            }
            JSObject appsObj = call.getObject("apps");
            JSONObject apps = appsObj == null ? null : new JSONObject(appsObj.toString());
            prefs().setConfig(call.getString("backendUrl"), call.getString("deviceToken"),
                    call.hasOption("autoReply") ? call.getBoolean("autoReply") : null, contacts, apps);
            call.resolve();
        } catch (Exception e) { call.reject("Configuration invalide : " + e.getMessage()); }
    }

    // ---- mode occupé automatique (détection d'un jeu au premier plan)
    @PluginMethod public void openUsageAccess(PluginCall call) { open(call, new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)); }

    @PluginMethod
    public void gameApps(PluginCall call) {
        JSObject r = new JSObject();
        r.put("apps", KoraGames.catalog(getContext()));
        call.resolve(r);
    }

    @PluginMethod
    public void syncGame(PluginCall call) {
        try {
            JSArray arr = call.getArray("pkgs");
            prefs().setGame(call.hasOption("enabled") ? call.getBoolean("enabled") : null, arr == null ? null : new JSONArray(arr.toString()));
            call.resolve();
        } catch (Exception e) { call.reject("Configuration invalide : " + e.getMessage()); }
    }

    // ---- rappels de rendez-vous
    @PluginMethod
    public void syncReminders(PluginCall call) {
        try {
            JSArray arr = call.getArray("items");
            KoraReminders.sync(getContext(), arr == null ? new JSONArray() : new JSONArray(arr.toString()), prefs());
            call.resolve();
        } catch (Exception e) { call.reject("Rappels invalides : " + e.getMessage()); }
    }

    // ---- journal de diagnostic du service
    @PluginMethod
    public void logs(PluginCall call) {
        JSObject r = new JSObject();
        r.put("logs", prefs().logs());
        call.resolve(r);
    }
    @PluginMethod
    public void clearLogs(PluginCall call) { prefs().clearLogs(); call.resolve(); }

    // ---- applications de messagerie compatibles (installées ou non, activées ou non)
    @PluginMethod
    public void apps(PluginCall call) {
        KoraPrefs p = prefs();
        JSArray arr = new JSArray();
        for (KoraApps.Entry e : KoraApps.CATALOG) {
            JSObject o = new JSObject();
            o.put("name", e.name);
            o.put("installed", KoraApps.installed(getContext(), e));
            o.put("enabled", p.appEnabled(e.name));
            arr.put(o);
        }
        JSObject r = new JSObject();
        r.put("apps", arr);
        call.resolve(r);
    }

    // ---- contacts du téléphone
    @PluginMethod
    public void pickContacts(PluginCall call) {
        if (!granted(Manifest.permission.READ_CONTACTS)) { call.reject("Autorisation Contacts manquante"); return; }
        new Thread(() -> {
            List<JSObject> out = new ArrayList<>();
            Set<String> seen = new HashSet<>();
            try (Cursor c = getContext().getContentResolver().query(ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                    new String[]{ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME, ContactsContract.CommonDataKinds.Phone.NUMBER},
                    null, null, ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME + " ASC")) {
                while (c != null && c.moveToNext() && out.size() < 500) {
                    String name = c.getString(0), num = c.getString(1);
                    if (name == null || name.trim().isEmpty() || !seen.add(name + "|" + num)) continue;
                    JSObject o = new JSObject(); o.put("name", name.trim()); o.put("phone", num == null ? "" : num.trim());
                    out.add(o);
                }
            } catch (Exception e) { call.reject("Lecture des contacts impossible : " + e.getMessage()); return; }
            JSArray arr = new JSArray();
            for (JSObject o : out) arr.put(o);
            JSObject r = new JSObject(); r.put("contacts", arr);
            call.resolve(r);
        }).start();
    }

    // ---- dictée vocale (reconnaissance Android, sans clé)
    @PluginMethod
    public void speech(PluginCall call) {
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, call.getString("lang", "fr-FR"));
        i.putExtra(RecognizerIntent.EXTRA_PROMPT, "Parle à Kora…");
        try { startActivityForResult(call, i, "speechResult"); }
        catch (Exception e) { call.reject("Reconnaissance vocale indisponible sur ce téléphone"); }
    }

    @ActivityCallback
    private void speechResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject r = new JSObject();
        String text = "";
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            ArrayList<String> list = result.getData().getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            if (list != null && !list.isEmpty()) text = list.get(0);
        }
        r.put("text", text);
        call.resolve(r);
    }

    @PluginMethod public void stopSpeech(PluginCall call) { call.resolve(); }
}

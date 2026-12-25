package app.kora.jarvis;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONObject;

/** Réglages locaux du service (écrits par l'interface via syncConfig). Le jeton appareil ne sort jamais de ce fichier privé. */
final class KoraPrefs {
    private final SharedPreferences sp;
    final Context ctx;

    KoraPrefs(Context ctx) { this.ctx = ctx.getApplicationContext(); sp = ctx.getApplicationContext().getSharedPreferences("kora", Context.MODE_PRIVATE); }

    /** Rappels de rendez-vous programmés [{id, at, title}] (gardés pour les reprogrammer après un redémarrage). */
    JSONArray reminders() { try { return new JSONArray(sp.getString("reminders", "[]")); } catch (Exception e) { return new JSONArray(); } }
    void setReminders(JSONArray a) { sp.edit().putString("reminders", a == null ? "[]" : a.toString()).apply(); }

    boolean autoGame() { return sp.getBoolean("autoGame", false); }
    JSONArray gamePkgs() { try { return new JSONArray(sp.getString("gamePkgs", "[]")); } catch (Exception e) { return new JSONArray(); } }
    void setGame(Boolean on, JSONArray pkgs) {
        SharedPreferences.Editor e = sp.edit();
        if (on != null) e.putBoolean("autoGame", on);
        if (pkgs != null) e.putString("gamePkgs", pkgs.toString());
        e.apply();
    }

    String backendUrl() { return sp.getString("backendUrl", ""); }
    String deviceToken() { return sp.getString("deviceToken", ""); }
    boolean autoReply() { return sp.getBoolean("autoReply", false); }
    boolean serviceWanted() { return sp.getBoolean("serviceWanted", false); }
    boolean overlayWanted() { return sp.getBoolean("overlayWanted", false); }
    /** Interrupteurs par application ({"WhatsApp":true,"SMS":false}). Une app absente de la liste reste activée. */
    JSONObject apps() {
        try { return new JSONObject(sp.getString("apps", "{}")); } catch (Exception e) { return new JSONObject(); }
    }
    boolean appEnabled(String app) { return apps().optBoolean(app, true); }
    JSONArray contacts() {
        try { return new JSONArray(sp.getString("contacts", "[]")); } catch (Exception e) { return new JSONArray(); }
    }

    void setConfig(String url, String token, Boolean autoReply, JSONArray contacts, JSONObject apps) {
        SharedPreferences.Editor e = sp.edit();
        if (url != null && !url.isEmpty()) e.putString("backendUrl", url.replaceAll("/+$", ""));
        if (token != null && !token.isEmpty()) e.putString("deviceToken", token);
        if (autoReply != null) e.putBoolean("autoReply", autoReply);
        if (contacts != null) e.putString("contacts", contacts.toString());
        if (apps != null) e.putString("apps", apps.toString());
        e.apply();
    }
    void setServiceWanted(boolean v) { sp.edit().putBoolean("serviceWanted", v).apply(); }
    void setOverlayWanted(boolean v) { sp.edit().putBoolean("overlayWanted", v).apply(); }

    // ---- journal de diagnostic (40 dernières lignes), lisible dans Réglages → Journal du service
    private static final Object LOG_LOCK = new Object();
    void log(String line) {
        synchronized (LOG_LOCK) {
            try {
                JSONArray old = new JSONArray(sp.getString("log", "[]"));
                JSONArray out = new JSONArray();
                for (int i = Math.max(0, old.length() - 39); i < old.length(); i++) out.put(old.get(i));
                String ts = new java.text.SimpleDateFormat("dd/MM HH:mm:ss", java.util.Locale.FRANCE).format(new java.util.Date());
                out.put(ts + "  " + line);
                sp.edit().putString("log", out.toString()).apply();
            } catch (Exception ignored) { }
        }
    }
    JSONArray logs() {
        synchronized (LOG_LOCK) { try { return new JSONArray(sp.getString("log", "[]")); } catch (Exception e) { return new JSONArray(); } }
    }
    void clearLogs() { synchronized (LOG_LOCK) { sp.edit().remove("log").apply(); } }

    /** Le contact existe-t-il dans la liste autorisée (même application + même nom ou même fin de numéro) ? */
    boolean isAllowed(String app, String sender) {
        String n = norm(sender);
        String d = digits(sender);
        JSONArray a = contacts();
        for (int i = 0; i < a.length(); i++) {
            JSONObject c = a.optJSONObject(i);
            if (c == null) continue;
            if (!norm(c.optString("app")).equals(norm(app))) continue;
            if (norm(c.optString("name")).equals(n)) return true;
            String p = digits(c.optString("phone"));
            if (d.length() >= 8 && p.length() >= 8 && p.endsWith(d.substring(d.length() - 8))) return true;
        }
        return false;
    }

    static String norm(String s) {
        if (s == null) return "";
        String t = java.text.Normalizer.normalize(s, java.text.Normalizer.Form.NFD).replaceAll("\\p{M}", "");
        return t.toLowerCase(java.util.Locale.ROOT).replaceAll("\\s+", " ").trim();
    }
    static String digits(String s) { return s == null ? "" : s.replaceAll("\\D", ""); }
}

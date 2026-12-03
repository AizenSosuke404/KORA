package app.kora.jarvis;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONObject;

/** Réglages locaux du service (écrits par l'interface via syncConfig). Le jeton appareil ne sort jamais de ce fichier privé. */
final class KoraPrefs {
    private final SharedPreferences sp;

    KoraPrefs(Context ctx) { sp = ctx.getApplicationContext().getSharedPreferences("kora", Context.MODE_PRIVATE); }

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

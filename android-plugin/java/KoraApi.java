package app.kora.jarvis;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

/** Appels HTTP vers le backend Kora (jeton appareil). À appeler hors du thread principal. */
final class KoraApi {
    private KoraApi() {}

    /** Retourne le texte de réponse à envoyer, ou null s'il ne faut pas répondre. */
    static String autoReply(KoraPrefs p, String app, String contact, String text, org.json.JSONArray history) throws Exception {
        if (p.backendUrl().isEmpty() || p.deviceToken().isEmpty()) {
            p.log("Impossible d'appeler Kora : " + (p.deviceToken().isEmpty() ? "jeton appareil absent (Réglages → Appareils → Connecter ce téléphone)" : "adresse du serveur absente"));
            return null;
        }
        JSONObject body = new JSONObject().put("app", app).put("contact", contact).put("text", text);
        if (history != null && history.length() > 0) body.put("history", history);
        HttpURLConnection c = (HttpURLConnection) new URL(p.backendUrl() + "/api/autoreply").openConnection();
        try {
            c.setRequestMethod("POST");
            c.setConnectTimeout(20000);
            c.setReadTimeout(60000); // le serveur gratuit peut mettre ~30 s à se réveiller
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            c.setRequestProperty("Authorization", "Bearer " + p.deviceToken());
            try (OutputStream o = c.getOutputStream()) { o.write(body.toString().getBytes(StandardCharsets.UTF_8)); }
            int code = c.getResponseCode();
            if (code != 200) { p.log("Serveur Kora : erreur HTTP " + code + (code == 401 ? " (jeton appareil refusé : reconnecte ce téléphone)" : "")); return null; }
            try (InputStream in = c.getInputStream()) {
                java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
                byte[] buf = new byte[4096]; int n;
                while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
                JSONObject r = new JSONObject(bo.toString("UTF-8"));
                JSONObject rdv = r.optJSONObject("rdv");
                if (rdv != null) {
                    try {
                        boolean ok = "confirmed".equals(rdv.optString("status"));
                        java.text.SimpleDateFormat f = new java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.ROOT);
                        f.setTimeZone(java.util.TimeZone.getTimeZone("UTC"));
                        long at = f.parse(rdv.getString("due_at")).getTime();
                        String title = rdv.optString("title", "Rendez-vous");
                        if (ok) KoraReminders.add(p.ctx, p, rdv.getString("id"), at, title);
                        KoraReminders.notifyNow(p.ctx, ok ? "Rendez-vous pris" : "Rendez-vous à valider", title + " · " + java.text.DateFormat.getDateTimeInstance(java.text.DateFormat.MEDIUM, java.text.DateFormat.SHORT).format(new java.util.Date(at)), (int) (at % 100000));
                        p.log("Rendez-vous " + (ok ? "confirmé" : "proposé (à valider dans Tâches)") + " : " + title);
                    } catch (Exception e) { p.log("Rendez-vous : lecture impossible (" + e.getMessage() + ")"); }
                }
                JSONObject note = r.optJSONObject("note");
                if (note != null) {
                    boolean urgent = note.optBoolean("urgent", false);
                    String t = note.optString("title", "Message laissé");
                    KoraReminders.notifyNow(p.ctx, urgent ? "Message urgent" : "Message laissé pendant ta partie", t, (int) (System.currentTimeMillis() % 100000));
                    p.log("Message transmis dans Tâches : " + t);
                }
                String reply = r.isNull("reply") ? null : r.optString("reply", null);
                if (reply == null || reply.trim().isEmpty()) {
                    p.log("Serveur Kora : pas de réponse · " + r.optString("status", "?") + (r.has("reason") ? " : " + r.optString("reason") : ""));
                    return null;
                }
                return reply.trim();
            }
        } finally { c.disconnect(); }
    }

    /** Réveille le serveur gratuit (best effort). */
    /** Signale au serveur qu'un jeu est (ou n'est plus) ouvert. Retourne true si le serveur a répondu. */
    static boolean busy(KoraPrefs p, boolean active) {
        try {
            if (p.backendUrl().isEmpty() || p.deviceToken().isEmpty()) return false;
            HttpURLConnection c = (HttpURLConnection) new URL(p.backendUrl() + "/api/busy/auto").openConnection();
            c.setRequestMethod("POST");
            c.setConnectTimeout(10000); c.setReadTimeout(40000);
            c.setRequestProperty("Content-Type", "application/json");
            c.setRequestProperty("Authorization", "Bearer " + p.deviceToken());
            c.setDoOutput(true);
            try (OutputStream o = c.getOutputStream()) { o.write(("{\"active\":" + active + "}").getBytes(StandardCharsets.UTF_8)); }
            int code = c.getResponseCode(); c.disconnect();
            if (code >= 400) p.log("Mode occupé automatique : le serveur a répondu HTTP " + code);
            return code < 400;
        } catch (Exception e) { p.log("Mode occupé automatique : " + e.getMessage()); return false; }
    }

    static void ping(KoraPrefs p) {
        try {
            if (p.backendUrl().isEmpty()) return;
            HttpURLConnection c = (HttpURLConnection) new URL(p.backendUrl() + "/api/health").openConnection();
            c.setConnectTimeout(10000); c.setReadTimeout(40000);
            c.getResponseCode(); c.disconnect();
        } catch (Exception ignored) { }
    }
}

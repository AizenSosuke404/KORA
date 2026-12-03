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
    static String autoReply(KoraPrefs p, String app, String contact, String text) throws Exception {
        if (p.backendUrl().isEmpty() || p.deviceToken().isEmpty()) return null;
        JSONObject body = new JSONObject().put("app", app).put("contact", contact).put("text", text);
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
            if (code != 200) return null;
            try (InputStream in = c.getInputStream()) {
                java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
                byte[] buf = new byte[4096]; int n;
                while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
                JSONObject r = new JSONObject(bo.toString("UTF-8"));
                String reply = r.isNull("reply") ? null : r.optString("reply", null);
                return reply == null || reply.trim().isEmpty() ? null : reply.trim();
            }
        } finally { c.disconnect(); }
    }

    /** Réveille le serveur gratuit (best effort). */
    static void ping(KoraPrefs p) {
        try {
            if (p.backendUrl().isEmpty()) return;
            HttpURLConnection c = (HttpURLConnection) new URL(p.backendUrl() + "/api/health").openConnection();
            c.setConnectTimeout(10000); c.setReadTimeout(40000);
            c.getResponseCode(); c.disconnect();
        } catch (Exception ignored) { }
    }
}

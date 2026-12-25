'use strict';
// À lancer APRÈS `npx cap add android` : installe la couche native Kora dans le projet Android généré.
// Idempotent (on peut le relancer). Usage : node scripts/patch-android.js
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const androidDir = path.join(root, 'android');
const PKG = 'app.kora.jarvis';
const MARK = '<!-- kora-native -->';

if (!fs.existsSync(androidDir)) { console.error('Dossier android/ introuvable : lance d\'abord `npx cap add android`.'); process.exit(1); }

// 1. Sources Java
const javaDir = path.join(androidDir, 'app/src/main/java', ...PKG.split('.'));
fs.mkdirSync(javaDir, { recursive: true });
const src = path.join(root, 'android-plugin/java');
for (const f of fs.readdirSync(src).filter((n) => n.endsWith('.java'))) fs.copyFileSync(path.join(src, f), path.join(javaDir, f));

// 2. MainActivity : enregistre le plugin Kora (avant super.onCreate, comme l'exige Capacitor)
fs.writeFileSync(path.join(javaDir, 'MainActivity.java'), `package ${PKG};

import android.content.ComponentName;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(KoraPlugin.class);
        super.onCreate(savedInstanceState);
        // Bouton Retour : l'app gère d'abord sa propre navigation ; depuis l'Accueil, elle passe en arrière-plan
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (getBridge() == null || getBridge().getWebView() == null) { moveTaskToBack(true); return; }
                getBridge().getWebView().evaluateJavascript("(function(){try{return window.__koraBack?window.__koraBack():false}catch(e){return false}})()", value -> {
                    if (!"true".equals(value)) moveTaskToBack(true);
                });
            }
        });
    }

    // À chaque retour dans l'app, on demande à Android de relancer l'écoute des notifications (il la coupe parfois en silence).
    @Override
    public void onResume() {
        super.onResume();
        try {
            NotificationListenerService.requestRebind(new ComponentName(this, KoraNotificationListener.class));
            new KoraPrefs(this).log("App ouverte : relance de l'écoute des notifications demandée");
        } catch (Exception ignored) { }
    }
}
`);

// 3. AndroidManifest : autorisations + services
const manifestPath = path.join(androidDir, 'app/src/main/AndroidManifest.xml');
let m = fs.readFileSync(manifestPath, 'utf8');
if (!m.includes(MARK)) {
  const perms = ['INTERNET', 'POST_NOTIFICATIONS', 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_SPECIAL_USE', 'SYSTEM_ALERT_WINDOW',
    'READ_CONTACTS', 'RECORD_AUDIO', 'RECEIVE_BOOT_COMPLETED', 'REQUEST_IGNORE_BATTERY_OPTIMIZATIONS', 'WAKE_LOCK', 'PACKAGE_USAGE_STATS']
    .filter((p) => !m.includes(`android.permission.${p}"`))
    .map((p) => `    <uses-permission android:name="android.permission.${p}" />`).join('\n');
  // Android 11+ : sans <queries>, getPackageInfo() ne voit pas les autres apps (liste « installée / non installée »).
  const pkgs = ['com.whatsapp', 'com.whatsapp.w4b', 'com.facebook.orca', 'org.telegram.messenger', 'org.telegram.messenger.web',
    'com.google.android.apps.messaging', 'com.android.mms', 'com.samsung.android.messaging', 'com.kalchat.app',
    'com.dts.freefireth', 'com.dts.freefiremax', 'com.tencent.ig', 'com.pubg.imobile', 'com.activision.callofduty.shooter', 'com.mobile.legends',
    'com.supercell.brawlstars', 'com.roblox.client', 'com.mojang.minecraftpe', 'jp.konami.pesam', 'com.miHoYo.GenshinImpact', 'com.supercell.clashroyale']
    .map((p) => `        <package android:name="${p}" />`).join('\n');
  const head = `    ${MARK}\n${perms}\n    <queries>\n        <intent><action android:name="android.speech.action.RECOGNIZE_SPEECH" /></intent>\n${pkgs}\n    </queries>\n\n    <application`;
  m = m.replace('<application', head);
  const comps = `
        <service android:name=".KoraNotificationListener" android:label="Kora" android:exported="true"
            android:permission="android.permission.BIND_NOTIFICATION_LISTENER_SERVICE">
            <intent-filter><action android:name="android.service.notification.NotificationListenerService" /></intent-filter>
        </service>
        <service android:name=".KoraService" android:exported="false" android:foregroundServiceType="specialUse">
            <property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE"
                android:value="Lecture des notifications de messagerie pour répondre automatiquement aux contacts autorisés par l'utilisateur" />
        </service>
        <service android:name=".OverlayService" android:exported="false" />
        <receiver android:name=".KoraReminderReceiver" android:exported="false" />
        <receiver android:name=".BootReceiver" android:exported="true">
            <intent-filter><action android:name="android.intent.action.BOOT_COMPLETED" /></intent-filter>
        </receiver>
    </application>`;
  m = m.replace('</application>', comps);
  fs.writeFileSync(manifestPath, m);
}

// 4. Icône de l'application (logo Kora)
const res = path.join(androidDir, 'app/src/main/res');
const icon = path.join(root, 'frontend/assets/icon-192.png');
if (fs.existsSync(res) && fs.existsSync(icon)) {
  fs.rmSync(path.join(res, 'mipmap-anydpi-v26'), { recursive: true, force: true });
  for (const d of fs.readdirSync(res).filter((n) => n.startsWith('mipmap-'))) {
    for (const n of ['ic_launcher.png', 'ic_launcher_round.png', 'ic_launcher_foreground.png']) fs.copyFileSync(icon, path.join(res, d, n));
  }
}

// 5. Signature fixe : si KORA_KEYSTORE_PATH est défini, l'APK est signé avec TA clé (installation par-dessus l'ancien APK possible).
// Sans cette variable, Gradle garde sa clé de test aléatoire (chaque build a alors une signature différente).
const gradlePath = path.join(androidDir, 'app/build.gradle');
const SIGN_MARK = '// kora-signing';
if (fs.existsSync(gradlePath)) {
  const g = fs.readFileSync(gradlePath, 'utf8');
  if (!g.includes(SIGN_MARK)) {
    fs.appendFileSync(gradlePath, `

${SIGN_MARK}
android {
    signingConfigs {
        debug {
            if (System.getenv("KORA_KEYSTORE_PATH")) {
                storeFile file(System.getenv("KORA_KEYSTORE_PATH"))
                storePassword System.getenv("KORA_KEYSTORE_PASSWORD")
                keyAlias System.getenv("KORA_KEY_ALIAS")
                keyPassword System.getenv("KORA_KEY_PASSWORD")
            }
        }
    }
}
`);
  }
}

console.log('Couche native Kora installée dans android/.');

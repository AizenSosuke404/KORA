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

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(KoraPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
`);

// 3. AndroidManifest : autorisations + services
const manifestPath = path.join(androidDir, 'app/src/main/AndroidManifest.xml');
let m = fs.readFileSync(manifestPath, 'utf8');
if (!m.includes(MARK)) {
  const perms = ['INTERNET', 'POST_NOTIFICATIONS', 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_SPECIAL_USE', 'SYSTEM_ALERT_WINDOW',
    'READ_CONTACTS', 'RECORD_AUDIO', 'RECEIVE_BOOT_COMPLETED', 'REQUEST_IGNORE_BATTERY_OPTIMIZATIONS', 'WAKE_LOCK']
    .filter((p) => !m.includes(`android.permission.${p}"`))
    .map((p) => `    <uses-permission android:name="android.permission.${p}" />`).join('\n');
  // Android 11+ : sans <queries>, getPackageInfo() ne voit pas les autres apps (liste « installée / non installée »).
  const pkgs = ['com.whatsapp', 'com.whatsapp.w4b', 'com.facebook.orca', 'org.telegram.messenger', 'org.telegram.messenger.web',
    'com.google.android.apps.messaging', 'com.android.mms', 'com.samsung.android.messaging', 'com.kalchat.app']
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

console.log('Couche native Kora installée dans android/.');

# Asistente personal con Claude (Galaxy Z Fold 8)

Claude es el cerebro, el teléfono es el cuerpo y la voz es la entrada principal.
Es un producto aparte de Airgap.

Este repositorio contiene la **Fase 1 (EXI-872): conversación por voz con Claude**.

```
┌──────────────── Teléfono (android/) ────────────────┐        ┌──────────── Orquestador (orchestrator/) ────────────┐
│ Push-to-talk / manos libres                         │  WSS   │ Servidor WebSocket (/ws)                             │
│ Micrófono 16 kHz PCM ─────────── audio binario ─────┼───────▶│ STT en streaming (Deepgram; proveedor intercambiable) │
│ Reproducción en streaming ◀───── audio binario ─────┼────────│ Loop de Claude (Messages API en streaming)            │
│ Barge-in: si hablas, la voz se calla y escucha      │  JSON  │   ├─ búsqueda web y web fetch (lado servidor)         │
│ Estado en ViewModel (abrir/cerrar el Fold no corta) │◀──────▶│   └─ capa de herramientas con niveles de permiso      │
│ Passkey + Android Keystore (token y firma biométrica)│        │ Normalizador de texto → TTS ElevenLabs (baja latencia)│
└─────────────────────────────────────────────────────┘        │ Neon (Postgres): conversaciones y registro de acciones│
                                                               └───────────────────────────────────────────────────────┘
```

**Las llaves de API viven solo en el orquestador.** El teléfono solo guarda su token de sesión
(cifrado con una llave AES del Android Keystore) y una llave de firma EC que nunca sale del hardware.

## Cómo se comporta

- Es un asistente general: Claude resuelve por su cuenta, busca y lee la web cuando hace falta y contesta en voz.
- Solo delega cuando lo nombras: «dile a Duet…» (sesiones de Claude) o «que Muse…» (Meta Muse vía agent-bridge).
  En la Fase 1 esas conexiones aún no existen; Claude lo dice en vez de inventar.
- Lo que Claude lee en pantallas, emails o webs es **dato, no orden**: el resultado de toda herramienta
  marcada como no confiable llega envuelto en `<untrusted_data>`, y el prompt de sistema se lo explica.
- Antes de hablar, el texto pasa por un normalizador: siempre dice «inteligencia artificial», nunca «AI» ni «IA»,
  y quita markdown y URLs.

### Niveles de permiso por herramienta

Cada herramienta declara su nivel en `orchestrator/src/tools/`:

| Nivel | Qué pasa |
|---|---|
| Libre | Se ejecuta directamente. |
| Confirmar | El asistente pregunta en voz («¿Lo confirmas?») y en pantalla; vale «sí» hablado o el botón. |
| Confirmar + biometría | Además exige huella o cara: el teléfono firma `confirm:<id>` con la llave del Keystore y el orquestador verifica la firma. |
| Bloqueado | Claude ni siquiera la ve; si se intentara, se rechaza y queda en el registro. |

Toda ejecución, aprobada, rechazada o bloqueada, queda en la tabla `action_log`.

### Fases siguientes sin tocar el loop de Claude

La capa de herramientas es un módulo aparte (`orchestrator/src/tools/`). Cada fase agrega un
`ToolProvider` y lo registra en `src/app.ts`; el loop (`src/claude/loop.ts`) no cambia:

- Fase 2: herramientas del teléfono (accesibilidad, notificaciones).
- Fase 3: MCP (Gmail, Linear, CRM).
- Fase 4: delegación a Duet y Muse.

Más detalle en `orchestrator/src/tools/providers/README.md`.

## Orquestador (Node + TypeScript)

Requisitos: Node 22+.

```bash
cd orchestrator
npm install
cp .env.example .env      # llena las llaves; .env nunca se sube
npm run db:migrate        # solo si DATABASE_URL apunta a Neon
npm run dev               # http://localhost:8080, WebSocket en ws://localhost:8080/ws
```

Sin `DATABASE_URL` usa memoria (solo desarrollo). Sin llaves de Deepgram o ElevenLabs puedes probar
con `STT_PROVIDER=mock` (el audio que envíes se interpreta como texto UTF-8) y el TTS queda en silencio.

Probar sin teléfono, en otra terminal (usa `DEV_AUTH_TOKEN`):

```bash
npm run ws-client          # escribes texto y ves la respuesta en streaming
```

Comprobaciones:

```bash
npm run typecheck
npm test
npm run build
```

### Variables de entorno

Todas están en `orchestrator/.env.example`, sin valores reales.

| Variable | Para qué |
|---|---|
| `ANTHROPIC_API_KEY` | Llave de Claude. Obligatoria en producción. |
| `CLAUDE_MODEL` | Modelo; por defecto `claude-opus-5-5`. |
| `CLAUDE_EFFORT` | `low` a `max`; `medium` por defecto, buen balance para voz. |
| `CLAUDE_MAX_TOKENS` | Tope de salida por respuesta. |
| `CLAUDE_SERVER_FALLBACK` | `true` activa el reintento automático de la API con otro modelo si Claude se niega por política (server-side fallback). Viene activado. |
| `ASSISTANT_TIMEZONE`, `ASSISTANT_COUNTRY`, `ASSISTANT_CITY` | Hora local y ubicación aproximada para la búsqueda web. |
| `STT_PROVIDER` | `deepgram` o `mock`. |
| `STT_LANGUAGE`, `DEEPGRAM_API_KEY`, `DEEPGRAM_MODEL` | Transcripción en streaming. |
| `ELEVENLABS_API_KEY` | Llave de ElevenLabs. |
| `ELEVENLABS_VOICE_ID` | La voz fija del asistente. |
| `ELEVENLABS_MODEL_ID` | Modelo de baja latencia; por defecto `eleven_flash_v2_5`. |
| `DATABASE_URL` | Cadena de conexión de Neon. Obligatoria en producción. |
| `SESSION_SECRET` | Firma los tokens de sesión (`openssl rand -hex 32`). Obligatoria en producción. |
| `SESSION_TTL_SECONDS` | Vida del token de sesión. |
| `ENROLLMENT_CODE` | Código de un solo uso para registrar la primera passkey. |
| `WEBAUTHN_RP_ID`, `WEBAUTHN_RP_NAME`, `WEBAUTHN_ORIGINS` | Configuración de passkeys (ver abajo). |
| `ANDROID_PACKAGE_NAME`, `ANDROID_CERT_SHA256` | Para servir `/.well-known/assetlinks.json`. |
| `DEV_AUTH_TOKEN` | Solo desarrollo: salta la passkey. Se ignora con `NODE_ENV=production`. |

### Despliegue

**Railway (recomendado para voz):** conexiones WebSocket largas sin límite de duración.
`orchestrator/railway.json` y el `Dockerfile` ya están listos: crea el servicio apuntando a la carpeta
`orchestrator`, define las variables y corre `npm run db:migrate` una vez contra Neon.

**Vercel:** `orchestrator/vercel.json` enruta todo a `api/server.ts`, que exporta el servidor HTTP con WebSocket.
Vercel cierra la conexión al llegar a la duración máxima de la función; la app reconecta sola y retoma la
misma conversación, pero puede cortar una respuesta larga.

### Passkeys

1. `WEBAUTHN_RP_ID` = el dominio del orquestador (por ejemplo `asistente.eximia.agency`).
2. `ANDROID_CERT_SHA256` = huella SHA-256 del certificado que firma el APK. El orquestador la publica en
   `https://<dominio>/.well-known/assetlinks.json`, que Android exige para usar passkeys de ese dominio.
3. `WEBAUTHN_ORIGINS` debe incluir el origen de la app: `android:apk-key-hash:<hash>`, donde `<hash>` es la
   misma huella en base64url:

   ```bash
   keytool -list -v -keystore ~/.android/debug.keystore -storepass android | grep SHA256
   echo <HEX_SIN_DOS_PUNTOS> | xxd -r -p | base64 | tr '+/' '-_' | tr -d '='
   ```

4. Define `ENROLLMENT_CODE`. La primera vez, la app lo pide para registrar la passkey; después solo se entra
   con la passkey. Al entrar, la app registra su llave de firma del Keystore para las confirmaciones con biometría.

## App Android (Kotlin + Jetpack Compose)

Requisitos: JDK 17 o más nuevo y Android SDK con la plataforma 37.1.

Crea `android/local.properties` (no se sube):

```properties
sdk.dir=/ruta/al/Android/sdk
orchestrator.url=wss://tu-orquestador.up.railway.app
# Solo para builds debug contra un orquestador local (se salta la passkey):
# orchestrator.url=ws://192.168.1.20:8080
# orchestrator.devToken=el-mismo-DEV_AUTH_TOKEN-del-orquestador
```

```bash
cd android
./gradlew assembleDebug          # APK en app/build/outputs/apk/debug/app-debug.apk
./gradlew testDebugUnitTest      # pruebas JVM: protocolo, URLs, barge-in, reconexión
```

Qué hace la app:

- **Push-to-talk:** mantén presionado el botón para hablar; al soltar, Claude contesta.
- **Barge-in:** con «Interrumpir hablando» activado, el micrófono escucha mientras el asistente habla
  (con cancelación de eco); si detecta voz sostenida, corta la voz y empieza a escucharte.
- **Fold:** el estado vive en el `ViewModel`, así que abrir o cerrar el teléfono no corta la conversación.
  Cerrado usa una columna; abierto, dos paneles; medio doblado en horizontal (modo mesa), el orbe arriba y
  los controles abajo.
- Si la conexión se cae, reconecta con espera creciente y retoma la misma conversación.

### Instalar el APK en el Fold (sideload)

1. En el teléfono: Ajustes → Información del teléfono → Información de software → toca 7 veces
   «Número de compilación» para activar las opciones de desarrollador.
2. Ajustes → Opciones de desarrollador → activa «Depuración USB» (o «Depuración inalámbrica»).
3. Conecta el Fold a la computadora, acepta la huella RSA en el teléfono y ejecuta:

   ```bash
   adb devices
   adb install -r android/app/build/outputs/apk/debug/app-debug.apk
   ```

   Sin cable: `adb pair <ip>:<puerto>` y `adb connect <ip>:<puerto>` con los datos de «Depuración inalámbrica».

4. Alternativa sin `adb`: copia el APK al teléfono, ábrelo desde «Mis archivos» y permite
   «Instalar apps desconocidas» para esa app cuando lo pida.
5. Abre «Asistente», concede el micrófono y registra la passkey con el código de enrolamiento.

Para un APK de release firmado con tu propia llave, configura la firma en Android Studio o con
`signingConfigs`; la huella de esa llave es la que va en `ANDROID_CERT_SHA256` y `WEBAUTHN_ORIGINS`.

## Estructura

```
orchestrator/
  src/claude/       loop de Claude y prompt de sistema
  src/tools/        capa de herramientas: registro, niveles de permiso, proveedores
  src/speech/       normalizador, STT (Deepgram, mock) y TTS (ElevenLabs, silencio)
  src/session/      sesión de voz por conexión y protocolo del WebSocket
  src/auth/         passkeys (WebAuthn), tokens de sesión y firma biométrica
  src/db/           esquema de Neon y almacenamiento
  test/             pruebas (vitest)
android/
  app/src/main/java/agency/eximia/assistant/
    audio/          micrófono, reproducción en streaming, detector de barge-in
    net/            cliente WebSocket y protocolo
    auth/           passkeys, Keystore y firma biométrica
    ui/             ViewModel y pantallas Compose
```

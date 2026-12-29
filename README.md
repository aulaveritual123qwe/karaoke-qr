# 🎤 Karaoke Star QR — PWA

Aplicación Web Progresiva (**PWA**) lista para usar y mejorar, diseñada para que los clientes de un karaoke escaneen el **código QR de su mesa** y envíen sus solicitudes de canciones en vivo a la cabina del DJ.

---

## ✨ Qué incluye

- **Escáner QR real con cámara** (`html5-qrcode`) + ingreso manual de mesa + botón de simulación rápida.
- **Auto-detección por URL**: Si un cliente escanea un QR con la cámara nativa de su celular que apunta a `https://tu-dominio.com/?mesa=Mesa%2004`, la app lo conecta automáticamente a la **Mesa 04**.
- **Formulario de pedido de canciones**: Nombre del cantante, canción, artista, género, tono (`+1`, `-1`, etc.), dedicatoria y **catálogo rápido buscable**.
- **Cola en vivo**: Tarjeta de *En Escenario Ahora*, tiempo estimado de espera, aplausos (👏) y filtro *Mis pedidos*.
- **Modo Cabina DJ** (PIN por defecto: `1234`):
  - Pasar canciones al escenario, marcar como completadas o eliminar.
  - **Generador de QR por mesa** listo para descargar en PNG o imprimir.
  - Exportar la lista de canciones a **CSV**.
- **Íconos personalizados** inspirados en tu logo (estrella roja + micrófono retro) en formatos `192x192`, `512x512`, `maskable`, `apple-touch-icon`, `favicon` y `logo-mark.svg`.
- **Instalable como App (PWA)** con `manifest.json` y `sw.js` (Service Worker).

---

## 🏠 Cómo probarlo en tu casa (PC + celulares en el mismo WiFi)

Necesitas **Node.js** instalado (https://nodejs.org). No hace falta instalar nada más.

1. Haz doble clic en **`iniciar-karaoke.bat`** (o en una terminal: `node server.js`).
2. Si Windows pregunta por el Firewall, marca **Redes privadas** y pulsa **Permitir**.
3. En la PC se abre `http://localhost:8080` → entra a **Cabina DJ** (PIN `1234`).
4. La ventana negra muestra la dirección para celulares, por ejemplo `http://192.168.1.6:8080/`.
5. En la Cabina DJ, genera el QR de cada mesa e imprímelo o muéstralo en pantalla.
6. Los invitados escanean el QR **con la cámara normal del celular** → se abre la app ya conectada a su mesa.

Todo se sincroniza en vivo: los pedidos de los celulares aparecen al instante en la cabina,
y cuando el DJ pasa una canción al escenario, todos los celulares lo ven.
La cola se guarda en `data/queue.json` (sobrevive si reinicias el servidor).

- **Cambiar el PIN:** `set DJ_PIN=5678 && node server.js`
- **Cambiar el puerto:** `set PORT=3000 && node server.js`

> Nota: el botón "Activar Cámara QR" *dentro* de la app solo funciona en la PC (localhost) o con HTTPS.
> En los celulares por WiFi usa la cámara normal del teléfono para escanear el QR: funciona igual.

Si abres `index.html` sin el servidor (Live Server, `python -m http.server`), la app sigue funcionando
pero en **modo local**: cada dispositivo tiene su propia cola y no se sincronizan entre sí.

---

## 🌐 Publicarlo en internet (servidor en línea, gratis con Render)

Así funciona desde cualquier lugar, con WiFi o datos móviles, y con HTTPS
(el botón de cámara de la app también funciona en celulares).

1. Sube esta carpeta a un repositorio de **GitHub** (puede ser privado).
2. Crea una cuenta en **https://render.com** (entrar con GitHub es lo más fácil).
3. En Render: **New → Blueprint** → elige tu repositorio. Render lee `render.yaml`.
4. Cuando te pida **DJ_PIN**, escribe tu PIN secreto (¡no uses 1234!).
5. Espera 1–2 minutos. Tendrás una dirección como `https://karaoke-qr.onrender.com`.
6. Abre esa dirección → **Cabina DJ** → genera e imprime los QR (ya apuntan a la dirección en línea).

**Plan gratuito de Render, tener en cuenta:**
- Si nadie lo usa por 15 minutos se "duerme"; la primera visita después tarda ~1 minuto en despertar.
  Ábrelo tú unos minutos antes de empezar la noche de karaoke.
- Al dormirse o reiniciarse **se borra la cola** (las canciones pendientes). Los QR siguen sirviendo.
- Para que nunca se duerma ni pierda datos, usa un plan pagado o agrega una base de datos.

Protecciones incluidas: el PIN se verifica en el servidor y se bloquea tras 8 intentos fallidos,
máx. 6 pedidos por minuto por persona y máx. 300 canciones en cola.

---

## 🔧 Ideas para mejorarla (Próximos pasos)

1. **Usarlo por internet (no solo en tu WiFi)**:
   - El servidor `server.js` sincroniza en tu red local. Para un local real con datos móviles, súbelo a un hosting con Node (Render, Railway, Fly.io) o usa Firebase/Supabase.
2. **Cambiar el PIN del DJ**:
   - Con servidor: variable `DJ_PIN` (ver arriba). Sin servidor: `const DJ_PIN` en `js/app.js`.
3. **Personalizar tu catálogo de canciones**:
   - Edita el arreglo `POPULAR_CATALOG` en `js/app.js` o cárgalo desde un archivo JSON externo.
4. **Cambiar colores o tipografía**:
   - Modifica las variables CSS (`--primary`, `--bg`, `--accent`) al inicio de `css/styles.css`.

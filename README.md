# 🎤 Karaoke Star QR — PWA

Aplicación Web Progresiva (**PWA**) lista para usar y mejorar, diseñada para que los clientes de un karaoke escaneen el **código QR de su mesa** y envíen sus solicitudes de canciones en vivo a la cabina del DJ.

---

## ✨ Cómo funciona

1. **El invitado escanea el QR de la carta** con la cámara del celular → entra directo a pedir canciones.
   El QR listo para imprimir está en **`qr-carta.png`**.
2. Escribe su nombre (solo la primera vez, el celular lo recuerda) y **busca cualquier canción** (se busca en YouTube, versiones karaoke).
3. Pulsa **Pedir** → entra a la cola, en el orden en que se pidió.
4. La **Pantalla del DJ / TV** (`/pantalla`) reproduce los videos uno tras otro, sola.
   Cuando una canción termina, empieza la siguiente.

En la pantalla del DJ puedes: **⏭ Siguiente**, **▶ reproducir ya**, **▲ subir** o **✕ quitar** una canción,
y generar/imprimir los **QR de las mesas**. Si no hay canciones, muestra un QR grande para pedir.

Si un video de YouTube no permite reproducirse fuera de YouTube, la pantalla lo salta automáticamente.

---

## 🏠 Cómo probarlo en tu casa (PC + celulares en el mismo WiFi)

Necesitas **Node.js** instalado (https://nodejs.org). No hace falta instalar nada más.

1. Haz doble clic en **`iniciar-karaoke.bat`** (o en una terminal: `node server.js`).
2. Si Windows pregunta por el Firewall, marca **Redes privadas** y pulsa **Permitir**.
3. En la PC se abre la **Pantalla del DJ** (`http://localhost:8080/pantalla`, entra directo). Conéctala a la TV.
4. La ventana negra muestra la dirección para celulares, por ejemplo `http://192.168.1.6:8080/`.
5. En la Pantalla del DJ, abre **QR para las mesas**, genera el QR de cada mesa e imprímelo.
6. Los invitados escanean el QR **con la cámara normal del celular** → se abre la app ya conectada a su mesa.

Todo se sincroniza en vivo: los pedidos de los celulares aparecen al instante en la cabina,
y cuando el DJ pasa una canción al escenario, todos los celulares lo ven.
La cola se guarda en `data/queue.json` (sobrevive si reinicias el servidor).

- **Poner un PIN a la pantalla (opcional):** `set DJ_PIN=5678 && node server.js`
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
4. **DJ_PIN** puedes dejarlo vacío (la pantalla entra directo) o poner un PIN si quieres protegerla.
5. Espera 1–2 minutos. Tendrás una dirección como `https://karaoke-qr.onrender.com`.
6. Abre `https://TU-DIRECCION/pantalla` en la PC/TV → genera e imprime los QR.

**Plan gratuito de Render, tener en cuenta:**
- Si nadie lo usa por 15 minutos se "duerme"; la primera visita después tarda ~1 minuto en despertar.
  Ábrelo tú unos minutos antes de empezar la noche de karaoke.
- Al dormirse o reiniciarse **se borra la cola** (las canciones pendientes). Los QR siguen sirviendo.
- Para que nunca se duerma ni pierda datos, usa un plan pagado o agrega una base de datos.

Protecciones incluidas: PIN opcional para la pantalla (se bloquea tras 8 intentos fallidos),
máx. 6 pedidos por minuto por persona y máx. 300 canciones en cola.

---

## 🔧 Ideas para mejorarla (Próximos pasos)

1. **Usarlo por internet (no solo en tu WiFi)**:
   - El servidor `server.js` sincroniza en tu red local. Para un local real con datos móviles, súbelo a un hosting con Node (Render, Railway, Fly.io) o usa Firebase/Supabase.
2. **Proteger la pantalla del DJ**:
   - Define la variable `DJ_PIN` (en Render: Environment). Sin ella, la pantalla entra directo.
3. **Personalizar tu catálogo de canciones**:
   - Edita el arreglo `POPULAR_CATALOG` en `js/app.js` o cárgalo desde un archivo JSON externo.
4. **Cambiar colores o tipografía**:
   - Modifica las variables CSS (`--primary`, `--bg`, `--accent`) al inicio de `css/styles.css`.

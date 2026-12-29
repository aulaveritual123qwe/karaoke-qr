# Karaoke QR

Los clientes escanean el QR, escriben su nombre y piden canciones. La cabina reproduce la cola, alterna los turnos y aplica los límites del local.

## Iniciar en Windows

1. Instala Node.js 18 o superior. No hace falta instalar paquetes.
2. Abre **iniciar-karaoke.bat**. También puedes ejecutar `npm start` y entrar en [la cabina local](http://localhost:8080/pantalla).
3. En el primer inicio, crea el usuario del encargado desde la PC que ejecuta el servidor, en `localhost`. Elige una contraseña de al menos ocho caracteres. Si ya usabas `DJ_PIN`, entra con el usuario `admin` y tu PIN.
4. Mantén abiertas la consola y la pantalla del DJ. Conecta esa PC a la TV y al equipo de sonido. Si el navegador pide un toque para iniciar el audio, pulsa el aviso en la cabina.
5. En **QR para la carta**, deja la mesa vacía y pulsa **Generar** para usar el mismo código en todo el bar. Puedes descargarlo o imprimirlo. Si quieres identificar cada mesa, escribe su nombre antes de generar el código.
6. Usa la cámara normal del teléfono en la misma red Wi-Fi. Prueba el enlace desde otro dispositivo antes de imprimir. Si la PC tiene varias redes, comprueba que la dirección que muestra la consola sea la de la red del bar.

**El archivo qr-carta.png que ya existe en el proyecto abre la versión pública de Render.** Para probar cambios locales usa el código generado en la cabina local. Si cambia la IP de la PC, genera otro QR o reserva una dirección estable en el router.

## Ajustes del local

Abre **Ajustes** en la cabina, cambia los valores y pulsa **Guardar cambios**. Los teléfonos conectados reciben los cambios al instante.

| Ajuste | Valor inicial | Funcionamiento |
| --- | --- | --- |
| Recibir pedidos | Activado | Al pausar, las canciones ya pedidas siguen su curso. |
| Pendientes por cliente | 2 | Admite de 1 a 20. Al empezar una canción se libera un lugar. Reducir el límite conserva los pedidos existentes. |
| Alternar por rondas | Activado | Alterna a quienes tienen canciones pendientes. Desactivado, sigue la hora de pedido. |
| Canciones por turno | 1 | De 1 a 10 canciones consecutivas antes de pasar a otra persona que esté esperando. |
| Duración máxima | 5 min | De 0 a 60. Al llegar al límite de reproducción se avanza. Con 0 se permite la canción completa. También afecta a la canción en curso. |
| Pausa entre canciones | 10 s | De 0 a 120. Cuando termina una canción con otra en espera, la cabina anuncia el siguiente turno. **Siguiente** omite la espera. |

El primer pedido establece el lugar en la ronda. Si Ana pide dos canciones y Beto pide una antes de que empiece la segunda de Ana, los turnos son Ana, Beto, Ana. La cabina puede subir, quitar o reproducir un pedido específico.

El cupo se asocia a una cookie de ese navegador durante 30 días. Dos personas en el mismo Wi-Fi pueden pedir independientemente aunque usen el mismo nombre. Dos personas que compartan navegador comparten el cupo. Cambiar de navegador o borrar las cookies crea una identidad nueva. No se registra la hora física de llegada al bar.

## En el celular

Escribe tu nombre, busca por canción o artista y pulsa **Pedir**. Abre **Mis pedidos** para ver tus pendientes con la posición real de cada uno. **Todos** muestra la cola completa. El aviso **Es tu turno** aparece cuando te toca cantar. Puedes guardar la página en favoritos o añadirla a la pantalla de inicio si tu navegador lo permite.

La búsqueda y el reproductor requieren internet. La cola necesita conexión al servidor de Node. Algunos videos no permiten reproducción integrada. La pantalla avisa y pasa al siguiente.

## Servidor y publicación

| Variable de entorno | Uso |
| --- | --- |
| `DJ_USER` | Usuario del encargado cuando se proporciona una contraseña por entorno. Por defecto es `admin`. |
| `DJ_PASSWORD` | Contraseña del encargado. Tiene prioridad sobre el PIN y la cuenta del archivo local. |
| `DJ_PIN` | Contraseña compatible con la versión anterior. |
| `PORT` | Puerto del servidor, inicialmente 8080. |
| `KARAOKE_DATA_DIR` | Carpeta de datos. Por defecto se usa `data` dentro del proyecto. |
| `YOUTUBE_API_KEY` | Clave opcional para la búsqueda oficial. Sin ella, la búsqueda lee la página de resultados de YouTube y puede depender de cambios del sitio. |

En Render, configura **DJ_USER** y **DJ_PASSWORD** en el entorno del servicio antes de desplegar. Si ya tienes un PIN funciona también como contraseña. Sin credenciales configuradas, la cabina pública permanece bloqueada. No incluyas credenciales en el repositorio.

Se guarda la cola en `queue.json`, los ajustes en `settings.json` y, si creaste una cuenta local, su verificador de contraseña en `admin.json`. Conserva esta carpeta en un volumen persistente si la instalación usa un sistema de archivos temporal. Usa una sola instancia de Node para la cola compartida. Las sesiones del encargado duran 16 horas o hasta cerrar sesión o reiniciar el proceso. Tras reiniciar, vuelve a entrar en la cabina. Una canción en curso se carga de nuevo desde el principio.

## Pruebas

Ejecuta `npm test` para verificar las rondas, el cupo por navegador, las pausas, los controles de la cabina, el inicio de sesión y la persistencia. Las pruebas usan carpetas temporales y no reproducen videos.

Antes de atender al público, prueba dos teléfonos, la TV, los altavoces y la conexión a internet del local. Comprueba el límite de tiempo con una pista que tengas autorización para reproducir.

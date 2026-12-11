# YourLaps Timing – Timing manual por Timing Point para RaceResult

App Android (APK con Capacitor) y web instalable (PWA) de **YourLaps Sports Timing**.
Funciona **sin conexión**: todo se guarda en el teléfono. La conexión solo se usa para actualizar los pendientes desde RaceResult y para enviar archivos.

## Qué hace

| Función | Detalle |
|---|---|
| Carga del evento | Lee directamente el backup **.ses** de RaceResult en el teléfono: Timing Points, concursos, splits, participantes, estado, fecha y zona horaria del evento. También acepta un **paquete .json** ligero que la app genera para repartir al resto del equipo. |
| Timing por bib | Teclado grande (3 tamaños). Al pulsar **GUARDAR**, la hora del dispositivo queda en formato RaceResult **D:HH:MM:SS**. |
| Día en la hora | Cuenta los días desde la fecha del evento del .ses (`Eventdate`) en su zona horaria (`EventTimeZone`). Ej.: con Eventdate 2026‑02‑20, el 21/02 a las 10:56:31 se registra como `1:10:56:31`, igual que en RaceResult. Opción para omitir el `0:` el primer día y para añadir decimales. |
| Llegadas en grupo (Fast‑tap) | **TIEMPO** marca solo la hora. Después se escriben los bibs, que se asignan en orden a esos tiempos. |
| OCR de dorsales | Cámara con zona guía. Lee el número sin internet (Tesseract) y lo cruza con los inscritos. Se puede corregir el número antes de guardar. La hora es la del momento de la captura. Tiene modo continuo y guardado automático opcional. |
| Validaciones | Avisa si el bib no está inscrito, si su concurso no pasa por este TP, si ya se registró o si está en DNF/DNS/DSQ. Bib **0** = marcador (convención RaceResult). |
| Pendientes por TP | Muestra quién falta por pasar en este punto, filtrado por concurso, con kilómetro, último punto donde se le vio y llamada directa si hay teléfono. La lista se puede compartir. |
| Actualización online | Consulta cada X segundos un **Simple API** de RaceResult. Los que ya pasaron o tienen DNF/DNS dejan de aparecer como pendientes. |
| Estados | Permite marcar DNF, DNS, DSQ, OK, MED (atención médica) o INFO, con nota, y compartirlos por **WhatsApp, SMS, correo** u otra app. También se exportan en CSV (Bib, Status 0/2/3/4…). |
| CSV para RaceResult | Archivo `TP_NOMBRE_DISPOSITIVO_AAAAMMDD-HHMMSS.csv` con columnas `Bib,Time`. Se pueden enviar solo los nuevos, con TP opcional como columna, separador configurable y opción de solo el primer paso. |
| Multi‑dispositivo | Cada teléfono elige su TP y su nombre de operador. Los archivos no se pisan. Los respaldos de otros dispositivos se pueden importar para tener un consolidado. |
| Reloj | Compara la hora del teléfono con un servidor y avisa si la diferencia pasa de 2 s. Permite aplicar una corrección. |
| Campo | Pantalla siempre encendida. **Vol+ = TIEMPO, Vol‑ = GUARDAR** (en la cámara, Vol+ captura). Acepta teclado o pulsador Bluetooth: dígitos, Enter = guardar, Espacio = tiempo. |

## Referencias evaluadas (lo que se tomó de cada una)

- **Webscorer PRO**: vistas *Fast‑tap* y *Keypad* (primero el tiempo y luego el bib para llegadas en grupo), soporte de pulsadores y escáneres Bluetooth, timing sin internet.
- **RaceGorilla (Gorilla Timing)**: teclado de timing con botones de tamaño configurable y una sola pantalla de trabajo.
- **RACE RESULT EventTools**: elegir el TP, teclear el bib y pulsar Go. Bib 0 = marcador, aviso si el reloj difiere más de 2 s del servidor y cálculo del día según el inicio del evento.
- **Lo que esta app añade**: funciona 100 % offline (EventTools trabaja contra el archivo online), OCR de dorsal con corrección, lista de pendientes por punto con “último visto”, estados compartibles por WhatsApp/SMS/correo y CSV nombrado por Timing Point.

## Instalar

### Opción A – APK Android (recomendada)
1. Sube esta carpeta a un repositorio de GitHub (rama `main`).
2. GitHub Actions ejecuta `.github/workflows/build.yml` y compila el APK. Descárgalo en **Actions → última ejecución → Artifacts → YourLaps-Timing-apk**.
3. Instálalo en cada teléfono (hay que permitir “instalar apps de origen desconocido”).

Para compilarlo en tu PC hace falta Android Studio o Android SDK + JDK 17: `npm install && npm run apk` → `android/app/build/outputs/apk/debug/app-debug.apk`.
Para publicarlo en Play Store hay que firmarlo con tu llave (`./gradlew assembleRelease` + keystore).

### Opción B – Web instalable (PWA)
El mismo workflow publica la carpeta `www` en GitHub Pages (actívalo en *Settings → Pages → Source: GitHub Actions*). Ábrela en Chrome Android y usa **Agregar a pantalla de inicio**. Tras la primera apertura funciona sin conexión, OCR incluido.
Nota: en la PWA, la consulta al API de RaceResult depende de que el servidor permita CORS. En el APK no hay esa limitación.

## Uso en carrera
1. **Coordinador**: carga el `.ses` y, en Ajustes, pulsa **Compartir paquete de evento**. Envía el `.json` al equipo (o carga el `.ses` en cada teléfono).
2. **Cada operador**: carga el archivo, elige su **Timing Point** y escribe su **nombre de dispositivo**. Luego comprueba el reloj en Ajustes.
3. Registra los bibs con el teclado, la cámara (OCR) o TIEMPO + bibs cuando llega un grupo.
4. Revisa **Pendientes** para seguridad. Marca DNF/DNS y compártelos.
5. En **Enviar**, manda el CSV, que lleva el nombre del TP, por WhatsApp, correo o Drive.

## Importar el CSV en RaceResult
El archivo trae `Bib,Time` con la hora en `D:HH:MM:SS`, relativa a la fecha del evento. Así guarda RaceResult el raw data: se verificó contra los tiempos del propio backup (p. ej. el bib 40 en TP_ELVALLE, `1:10:56:31`).
Al importarlo como tiempos o raw data desde archivo, elige el **Timing Point indicado en el nombre del archivo**. Si prefieres que el TP vaya dentro del archivo, activa *Incluir columna TimingPoint*. Haz una prueba con pocos registros antes de la carrera para confirmar el mapeo de columnas en tu versión de RaceResult.

## Configurar el Simple API (pendientes online)
1. En RaceResult crea una lista, por ejemplo `App|Estado TP`, con las columnas **Bib**, **Status** y una columna por punto, nombrada **igual que el Timing Point o el Split** (`TP_GATUN`, `3Hermanas`, `ELValle`…). Cada una debe mostrar el tiempo de ese split y quedar vacía si el corredor no pasó.
2. En **Basic Settings → Access Rights/Simple API** añade una llave con `lists/create?listname=App%7CEstado%20TP&format=csv`.
3. Pega la URL pública en **Ajustes → Actualización online** y elige cada cuántos segundos consultar (mínimo 15).
   También sirve una lista filtrada que devuelva solo los bibs que ya pasaron el punto: marca *“La URL devuelve solo los bibs…”*.

Códigos de estado (los mismos del .ses): 0 = OK, 1 = fuera de competencia, 2 = DSQ, 3 = DNF, 4 = DNS. También se aceptan en texto.

## Estructura
```
www/                 App (HTML/CSS/JS sin framework) + librerías offline
  js/app.js          Interfaz y lógica
  js/timefmt.js      Formato de tiempo RaceResult D:HH:MM:SS
  js/ses.js          Lectura del .ses (SQLite con sql.js)
  js/ocr.js          OCR de dorsales (Tesseract.js, local)
  js/api.js          Simple API (CSV/JSON) y reloj
  js/share.js        Compartir (nativo en APK / Web Share en PWA)
  js/store.js        Base local (IndexedDB)
  sw.js              Caché offline (PWA)
android/             Proyecto Android (Capacitor 6): permisos de cámara, teclas de volumen, pantalla encendida
.github/workflows/   Compilación del APK y publicación de la PWA
```

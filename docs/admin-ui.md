# Panel de administración NEXUS

## Acceso y alcance

Abre `/admin` (también se reconocen rutas cuyo pathname comienza por `/admin`). `web/main.jsx` selecciona `Admin` o la tienda existente sin incorporar un router.

El panel está diseñado para **este laboratorio local**. No incluye credenciales de demostración ni debe exponerse directamente a internet como una solución de autenticación de producción.

- Al abrir, consulta `GET /api/admin/session`; mientras responde, muestra un indicador de carga.
- Si `needsSetup` es verdadero, solicita nombre, correo y una contraseña elegida por el usuario (12–128 caracteres), con confirmación local. La configuración inicial llama a `POST /api/admin/setup` una sola vez.
- Si el administrador ya existe, muestra el acceso por correo y contraseña mediante `POST /api/admin/login`.
- Las solicitudes usan `credentials: 'same-origin'`. La cookie de sesión HttpOnly la administra el servidor. El token CSRF permanece exclusivamente en memoria y se envía como `X-CSRF-Token` en escrituras autenticadas y cierre de sesión. No se guardan credenciales ni tokens en almacenamiento del navegador.
- HTTP 401/403 en el panel borra la autenticación de la interfaz y exige un nuevo acceso. Los errores de conexión y HTTP 503 se muestran como errores, no como resultados satisfactorios.
- El cierre de sesión es una acción protegida contra doble envío. Después de `POST /api/admin/logout`, el panel vuelve a consultar la sesión y confirma que es anónima antes de anunciar el cierre.

## Artículos

`Artículos` muestra datos de `GET /api/admin/products`, búsqueda por nombre/código/marca/categoría y edición individual.

- Crear: `POST /api/admin/products`. El identificador usa minúsculas, números y guiones; es permanente.
- Editar: `PATCH /api/admin/products/:id`. Solo se envían campos que cambiaron frente a la instantánea original del formulario.
- **Si el inventario no cambió, no se incluye `stock`.** Esto evita sobrescribir existencias vendidas mientras el formulario estaba abierto. Si cambia, se envía también `expectedStock` con el inventario original para que el servidor detecte conflictos.
- Los precios del formulario están en pesos dominicanos. Se aceptan cadenas como `19.99`, sin separadores de miles, con hasta dos decimales. La conversión a centavos usa aritmética entera con `BigInt`, no redondeo de punto flotante. `0`, exponentes, comas, valores negativos y más de dos decimales no son precios válidos.
- Las especificaciones se introducen una por línea: 1–8 líneas de hasta 120 caracteres.
- El servidor genera la ilustración SVG según la categoría; no existe carga de archivos.

## Descuentos

`Descuentos` consulta `GET /api/admin/discounts` y permite crear, editar, activar y desactivar códigos. No hay eliminación.

- Crear: `POST /api/admin/discounts`; editar/alternar: `PATCH /api/admin/discounts/:code`.
- Código inmutable de 3–32 caracteres: mayúsculas, números, guiones o guiones bajos; comienza por letra o número.
- `percent`: porcentaje entero de 1 a 100. `fixed`: monto en RD$ que se convierte exactamente a centavos.
- La compra mínima admite `0.00`. Los campos vacíos de límite de usos y vencimiento se envían como `null`, permitiendo limpiar condiciones existentes.
- El selector de fecha usa la hora local del navegador, requiere una fecha futura y la convierte explícitamente a ISO UTC. Para editar un descuento con una fecha ya vencida, se debe quitar o sustituir esa fecha; el botón independiente de activación/desactivación solo cambia `active`.
- `used`, `version` y el código no se envían en la edición. El servidor conserva el contador y controla la versión.
- La tabla distingue habilitación de elegibilidad: un código activo aún puede estar vencido o haber alcanzado su límite.

## Confirmación y errores

Después de una escritura, se recargan las listas y se busca el artículo/código exacto, comprobando los campos enviados. Solo después se muestra una confirmación. No hay actualización optimista de inventario ni de descuentos.

Si el servidor acepta una escritura pero falla la lectura posterior, la interfaz advierte que el cambio fue aceptado pero no se pudo verificar y pide actualizar antes de repetir una creación. Los conflictos de inventario se muestran como errores del servidor; cerrar el formulario y actualizar permite cargar una instantánea nueva.

Los resúmenes reflejan exclusivamente el catálogo, la suma de sus existencias y los descuentos habilitados obtenidos del servidor. No incluyen ingresos, pedidos ni métricas simuladas.

## Interfaz y accesibilidad

Estética grafito/lima, CSS con clases `admin-*`, etiquetas explícitas, estados de error con `role="alert"`, confirmaciones con `role="status"`, pestañas manejables con flechas/Inicio/Fin y formularios en el `Dialog.jsx` existente para foco/modalidad. Los envíos y el cierre se protegen con bloqueos en memoria, no solo con botones deshabilitados.

En pantallas pequeñas, las tablas se desplazan horizontalmente dentro del panel, sin ampliar el documento. El contenedor desplazable tiene `position: relative` para contener también las etiquetas accesibles posicionadas y evitar desbordamiento horizontal de la página.

## Verificación realizada

```sh
node --test tests/admin-ui.test.mjs
npm run build
```

Resultado: **9 pruebas aprobadas** y compilación Vite correcta. Las utilidades se desarrollaron por ciclos verticales RED → GREEN: conversión monetaria, diferencias de artículos/inventario, descuentos, cookies/CSRF, errores HTTP, credenciales, lectura de sesión y conversiones de edición. La última prueba es un contrato estático de etiquetas y selección de entrada; no pretende sustituir E2E.

Se ejecutó además una prueba Playwright **con API simulada e interceptación de los archivos compilados, sin iniciar un servidor**: configuración inicial, creación/edición de artículo, protección `expectedStock`, descuento fijo, activación/desactivación, cierre con HTTP 503 sin fingir éxito, cierre verificado, acceso y limpieza de autenticación con HTTP 403. Se revisaron capturas de escritorio y móvil; el documento móvil midió 390 px para un viewport de 390 px y no hubo errores de JavaScript del navegador.

Esa prueba simulada no valida DynamoDB, cookies HttpOnly reales, middleware CSRF ni las rutas reales del servidor. La integración E2E contra el backend reiniciado queda a cargo del flujo del proyecto (`tests/e2e-admin.mjs`, mantenido por el agente principal). No se inició ningún servidor de larga duración ni se crearon credenciales reales durante esta implementación.

## Archivos

- `web/Admin.jsx`: autenticación, navegación y gestión.
- `web/admin.css`: estilos aislados y adaptación responsive.
- `web/admin-model.mjs`: utilidades y transporte administrativo.
- `web/main.jsx`: selección `/admin`/tienda.
- `tests/admin-ui.test.mjs`: utilidades y contrato de entrada.
- `docs/admin-ui.md`: este documento.

# NEXUS — alcance del laboratorio

## Objetivo
Tienda local de productos tecnológicos y gamer, con interfaz en español y moneda DOP. Los productos, sus especificaciones y precios son ficticios; no constituyen ofertas comerciales.

## Arquitectura
- React + Vite: catálogo, filtros, detalle, carrito y checkout de prueba.
- Node.js + Express: API de servidor con validación y cálculo de precios.
- DynamoDB en LocalStack: productos, inventario, pedidos, descuentos, administrador, sesiones y registros de idempotencia/outbox.
- S3 en LocalStack: ilustraciones SVG originales de los productos, servidas a través de la API.
- SQS en LocalStack: eventos de pedidos y procesamiento asíncrono.

## Límites de seguridad
- Todo funciona en esta máquina. API y web escuchan únicamente en loopback.
- Solo endpoint local de LocalStack y credenciales ficticias; no utiliza credenciales AWS del usuario.
- Recursos dedicados con prefijo `nexus-dev-`; las pruebas deben usar sus propios recursos temporales y eliminarlos sin afectar los de desarrollo.
- No incluye pagos, captura de tarjetas, usuarios reales, correos, envíos ni publicación en Internet.
- Usar datos ficticios en checkout. El laboratorio no sustituye controles de producción.
- Los pedidos se consultan con un token de seguimiento aleatorio: no se ofrece listado público de datos de clientes.
- No se modifica la instalación de LocalStack, su plan o su licencia.

## Criterios de aceptación
1. El catálogo se lee desde DynamoDB y las imágenes desde S3, sin datos alternativos que oculten fallos de conexión.
2. Búsqueda, categorías, ordenamiento y carrito funcionan en escritorio y móvil.
3. El servidor valida artículos, cantidades y stock y calcula el importe, sin confiar en precios enviados por el navegador.
4. Pedidos y descuentos de inventario se escriben de forma atómica; reintentar una petición no duplica el pedido.
5. Un pedido comprometido sobrevive a un fallo de SQS mediante outbox y se procesa posteriormente.
6. Se ejecuta una compra completa de prueba y se verifica el pedido persistido y su procesamiento.
7. Build y pruebas se ejecutan con salida real; los límites o fallos pendientes se documentan.

## Ampliación administrativa incluida
Login y configuración inicial de un único administrador, gestión de artículos/precios/inventario y códigos de descuento con aplicación transaccional en pedidos. Ver `admin-backend.md`, `admin-ui.md` y `discounts.md`.

## Evolución opcional
Cognito, funciones Lambda/API Gateway, notificaciones SES/SNS y despliegue de infraestructura como código. Agregarlos exige verificar antes su operación y las funciones permitidas por el plan activo.

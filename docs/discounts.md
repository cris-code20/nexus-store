# Cupones y cotizaciones

Implementación local en DynamoDB/LocalStack. `registerDiscountRoutes(app, ctx, security)` se registra después de `registerAdminRoutes`; `security.requireAdmin` autentica la sesión y `security.requireWrite` exige Origin local y `X-CSRF-Token`. Los pedidos siguen utilizando `createOrder(ctx, body)` y conservan las exportaciones `ApiError`, `createOrder`, `getItem` y `publicOrder` de `server/orders.mjs`.

## Código y dinero

- Código canónico: trim, mayúsculas y `/^[A-Z0-9][A-Z0-9_-]{2,31}$/` (3–32 caracteres).
- Toda cantidad monetaria es un entero en centavos; `currency` siempre es `DOP`.
- `subtotal` suma precios de DynamoDB por cantidad; nunca se aceptan precios ni totales del cliente.
- Porcentaje: `floor(subtotal * value / 100)`.
- Fijo: `min(subtotal, value)`. El descuento nunca supera el subtotal y el total nunca es negativo.
- El cupón es opcional. Sin cupón: `discount: 0`, `discountCode: null`, `total === subtotal`.

## Cotizar un carrito

`POST /api/cart/quote` es público:

```json
{
  "items": [{ "productId": "mouse-drift", "quantity": 2 }],
  "discountCode": " ahorro10 "
}
```

Respuesta `200`:

```js
{
  items: [{ productId, name, quantity, unitPrice }],
  subtotal, discount, total, discountCode, currency: 'DOP'
}
```

La validación es estricta: 1–20 líneas, cantidades enteras de 1 a 20, duplicados agregados y máximo 20 unidades por producto después de agregarlos. Un producto ausente o con identidad inconsistente devuelve `404`; inventario insuficiente devuelve `409`. Los productos dinámicos con clave `PRODUCT#id` no necesitan estar en el catálogo estático. Los campos desconocidos (incluidos `unitPrice`, `price`, `subtotal`, `discount` y `total`) se rechazan con `400`.

La cotización consulta inventario y cupón, pero **no reserva stock ni consume usos**. Checkout vuelve a calcular y validar; una cotización no garantiza que la compra posterior tenga disponibilidad.

## Administración

Todas las rutas siguientes requieren una sesión administrativa real; las escrituras también requieren Origin autorizado y CSRF. Las respuestas administrativas son `no-store` mediante el middleware administrativo.

### Crear

`POST /api/admin/discounts`:

```js
{
  code: 'AHORRO10',
  type: 'percent',       // 'percent' | 'fixed'
  value: 10,             // entero: percent 1–100; fixed 1–100000000
  active: true,          // predeterminado true
  minSubtotal: 0,        // entero 0–100000000; predeterminado 0
  maxUses: null,         // null o entero 1–1000000; predeterminado null
  expiresAt: null        // null o datetime ISO con zona horaria; predeterminado null
}
```

`expiresAt` se normaliza a UTC ISO. Las fechas de vencimiento proporcionadas deben ser futuras; para probar cupones vencidos se pueden insertar fixtures directamente en DynamoDB. No se aceptan `used`, `version`, `createdAt` ni otros campos controlados por el servidor.

Respuesta `201`:

```js
{
  discount: {
    code, type, value, active, minSubtotal, maxUses, expiresAt,
    used: 0, version: 1, createdAt
  }
}
```

Se guarda en `DISCOUNT#CODE`. Un código duplicado devuelve `409` sin sobrescribir el registro.

### Listar

`GET /api/admin/discounts` devuelve `{ discounts }`, ordenado por código. Recorre todas las páginas de Scan, incluso cuando una página filtrada no tiene resultados. Solo incluye claves `DISCOUNT#` y los campos explícitos del contrato anterior: nunca retorna claves internas, credenciales administrativas, tokens de sesión ni atributos adicionales del documento.

### Editar

`PATCH /api/admin/discounts/:code` acepta un objeto no vacío con cualquiera de `type`, `value`, `active`, `minSubtotal`, `maxUses` y `expiresAt`. No permite renombrar el código ni modificar `used`, `version` o `createdAt`. Valida la combinación final de tipo y valor, no solo los campos presentes en el PATCH.

Devuelve `200 { discount }`. Realiza un Update condicional sobre la versión que acaba de leer; incrementa `version`, mantiene `createdAt` y **no sobrescribe `used`**, ni siquiera si checkout incrementa usos durante la edición. Dos ediciones que leen la misma versión no pueden confirmar ambas: la perdedora recibe `409` y debe volver a cargar el cupón. Ediciones sucesivas que leen versiones diferentes pueden confirmar normalmente. Cupón inexistente: `404`; cuerpo o código inválido: `400`.

## Aplicar al pedido

`POST /api/orders` conserva `customer`, `items` e `idempotencyKey`; ahora acepta además `discountCode?: string`. La respuesta mantiene los campos anteriores del pedido y agrega `subtotal`, `discount` y `discountCode` junto a `total` y `currency`.

El fingerprint incluye el código canónico solo cuando fue proporcionado. Los fingerprints de pedidos sin cupón conservan su forma anterior. El replay de una clave existente ocurre **antes** de consultar el estado actual del cupón, de modo que desactivar, editar, agotar o vencer el cupón no cambia un pedido ya confirmado. Reutilizar la clave con otro código o sin el cupón original devuelve `409`. También se vuelve a comprobar el replay cuando otra solicitud confirma entre la primera consulta de idempotencia y la lectura del cupón.

Un cupón nuevo debe existir, estar activo, no estar vencido, cumplir `minSubtotal` y tener usos disponibles. Se devuelve un error explícito en español (`400` o `409`); nunca se elimina silenciosamente el descuento para cobrar precio completo.

Stock, pedido, registro de idempotencia, outbox e incremento de `used` se confirman en **el mismo `TransactWrite`**. La actualización del cupón comprueba la versión leída, `active === true`, `expiresAt > ahora` si existe vencimiento y `used < maxUses` si tiene límite. Una edición posterior a la lectura, el último uso concurrente o un fallo de inventario cancela toda la transacción. Un checkout fallido no consume el cupón ni la clave de idempotencia.

## Verificación real

```sh
node --test tests/discounts.test.mjs
npm test
```

Las pruebas usan `createApp`, configuración real de administrador, middleware real y clientes AWS reales contra `http://127.0.0.1:4566` con credenciales dummy `test/test`; no hay mocks de AWS. Cada fixture tiene un prefijo único `nexus-test-discounts-<uuid>`, cierra HTTP en el hook de limpieza, elimina únicamente sus recursos y verifica la ausencia de su tabla, bucket y cola antes de destruir los clientes. Para tolerar contención entre suites en el emulador, solo estos clientes de prueba amplían `requestTimeout` a 20 segundos; la configuración de producción no cambia.

Cobertura: porcentaje con redondeo, fijo y tope, cupón opcional, cotización sin reservas, límites y precios falsificados, mínimo, vencimiento, desactivación, agotamiento, último uso concurrente, replay después de cambios, conflictos de fingerprint, CRUD protegido, paginación real superior a un megabyte, lista sin secretos, ediciones concurrentes, preservación de usos y rollback de inventario/pedido/idempotencia/outbox.

Se observaron fallos RED antes de implementar cada corte funcional: campo de cupón rechazado (`400`), cálculo fijo incorrecto, cupón desactivado aceptado, siete ganadores para un solo uso, retries que devolvían `409` después de confirmar, exportación/rutas de cotización ausentes, cotización sin comprobar stock y rutas administrativas ausentes. Las pruebas de regresión adicionales verifican invariantes ya implementadas sin cambiar el sistema bajo prueba.

# NEXUS · Ecommerce tecnológico y gamer

Tienda de laboratorio en español y pesos dominicanos (DOP), con administrador, catálogo, carrito, cupones y procesamiento asíncrono de pedidos. Usa APIs compatibles con AWS dentro de **LocalStack**, infraestructura declarada en **Terraform** y comprobaciones automatizadas en **GitHub Actions**.

> **Alcance:** publicar el código en GitHub no publica la tienda en Internet. Este repositorio no despliega en AWS real, no procesa pagos ni envía productos. No introduzcas tarjetas, credenciales AWS reales ni datos personales de clientes. No está listo para exposición pública.

## Contenido

1. [Qué construimos](#qué-construimos)
2. [Arquitectura y por qué usamos cada pieza](#arquitectura-y-por-qué-usamos-cada-pieza)
3. [Preparación y ejecución local](#preparación-y-ejecución-local)
4. [Terraform: infraestructura reproducible](#terraform-infraestructura-reproducible)
5. [Administrador y operación de la tienda](#administrador-y-operación-de-la-tienda)
6. [GitHub Actions y sus límites](#github-actions-y-sus-límites)
7. [Pruebas y evidencias](#pruebas-y-evidencias)
8. [Git, secretos y mantenimiento](#git-secretos-y-mantenimiento)
9. [Problemas frecuentes](#problemas-frecuentes)
10. [Documentación y próximos pasos](#documentación-y-próximos-pasos)

## Qué construimos

- Catálogo inicial de diez artículos ficticios: componentes, periféricos, monitores y laptops; admite artículos creados desde el panel.
- Búsqueda, categorías, ordenamiento, detalle y carrito persistente en el navegador.
- Administrador único con configuración inicial, login, sesiones y cierre de sesión.
- Creación y edición de artículos, precios, especificaciones e inventario.
- Cupones porcentuales o fijos, compra mínima, vencimiento y límite global de usos.
- Pedidos con stock y uso de cupones transaccionales, reintentos idempotentes y seguimiento privado.
- Confirmación en segundo plano mediante SQS, con recuperación de eventos pendientes.

Los precios y especificaciones iniciales son ficticios, no ofertas comerciales.

## Arquitectura y por qué usamos cada pieza

```mermaid
flowchart LR
  U[Navegador: tienda y admin] --> R[React + Vite]
  R --> API[Node.js + Express]
  API --> DB[(DynamoDB local)]
  API --> S3[(S3 local: SVG)]
  DB --> O[Outbox persistente]
  O --> Q[SQS local]
  Q --> W[Worker Node.js]
  W --> DB
  TF[Terraform] -. crea recursos .-> DB
  TF -. crea recursos .-> S3
  TF -. crea recursos .-> Q
```

**LocalStack emula los servicios, Terraform administra su infraestructura y la aplicación administra sus datos.** Son responsabilidades diferentes: un `terraform apply` no crea usuarios, contraseñas, productos ni pedidos.

| Decisión | Qué hace y por qué | Coste, alternativa o límite | Cómo comprobarla |
|---|---|---|---|
| React + Vite | Construye una interfaz de tienda/admin y una compilación estática rápida. | Un HTML simple sería menor, pero complica el estado compartido y los formularios. | `npm run build`; abrir catálogo y panel. |
| Express en Node.js | Centraliza validación, autorización y cálculo de importes. | El navegador no es una frontera de confianza; no debe decidir precios. | Enviar un precio manipulado debe fallar, no cambiar el total. |
| LocalStack | Permite practicar con APIs AWS en una máquina y en CI. | No garantiza paridad total con AWS ni disponibilidad de licencias; no es un despliegue AWS. | Operaciones reales de SDK y Terraform contra loopback. |
| DynamoDB | Guarda catálogo, stock, pedidos, admin, sesiones, cupones y outbox. Una tabla con claves prefijadas simplifica este laboratorio. | Un modelo relacional sería válido; aquí se aprende acceso por clave y transacciones AWS. No es una recomendación universal de una sola tabla. | Lecturas consistentes en las pruebas de integración. |
| Índice `outbox` | Encuentra eventos pendientes sin escanear todos los pedidos en cada ciclo. | Requiere mantener el atributo `kind` solo en los eventos pendientes. | Esquema/GSI verificado antes de arrancar en modo Terraform. |
| S3 privado detrás de la API | Almacena SVG originales sin depender de imágenes externas. | No incluye fotografías subidas; no se acepta SVG arbitrario de usuarios. | Leer la imagen exacta desde S3 a través de `/api/images/...`. |
| SQS + worker | Desacopla recibir un pedido de confirmarlo en segundo plano. | SQS puede entregar duplicados; no equivale a un procesamiento exactamente una vez. | Comprobar transición del pedido guardado a `confirmed`. |
| Outbox transaccional | Guarda el evento junto al pedido antes de intentar enviarlo a SQS. | Añade un dispatcher, pero evita perder pedidos cuando la cola falla. | Apagar la dependencia en una prueba y recuperar el evento después. |
| Centavos enteros | Evita redondeos binarios en precios, subtotales y descuentos. | La UI convierte RD$ a centavos; porcentaje redondeado hacia abajo y fijo limitado al subtotal. | Pruebas de conversión y aritmética. |
| Idempotencia y condiciones | Un mismo intento no descuenta dos veces stock/cupones; dos compradores no pueden ganar la última unidad. | La misma clave con otro contenido se rechaza. | Compras concurrentes y reintentos contra DynamoDB. |
| Sesión del servidor | Guarda hash scrypt con sal y sesiones opacas con expiración, cookies HttpOnly/SameSite=Strict y CSRF. | Es una solución local; un proveedor de identidad y HTTPS serían preferibles en producción. No usa Cognito. | Login, expiración, autorización, CSRF y rechazo de cookie revocada. |
| Terraform + lockfile | Declara tabla, índice, bucket y cola; permite revisar el plan y reproducir el entorno. | Hay que custodiar el state; no se adopta automáticamente infraestructura existente. | `fmt`, `validate`, pruebas, apply, plan sin cambios y destroy aislado. |
| Actions separadas | Quality valida código sin secretos; integración usa un emulador autenticado en una ejecución confiable. | Un Quality verde no significa que toda la integración se ejecutó. | Revisar las dos ejecuciones por separado en Actions. |
| Versiones y SHA fijados | Evita que una etiqueta flotante cambie silenciosamente herramientas o acciones. | Los parches de seguridad no llegan solos: hay que revisar y actualizar los pins. | `package-lock.json`, `.terraform.lock.hcl` y SHA completos en YAML. |

### Qué pasa al confirmar una compra

1. El servidor vuelve a leer los precios y valida productos, cantidades, stock y cupón; una cotización no reserva nada.
2. Una transacción escribe pedido, descuento de inventario, uso del cupón, idempotencia y outbox. Si falla una condición, se revierte el conjunto.
3. El dispatcher envía el evento a SQS y luego lo marca enviado. Un fallo entre ambos pasos puede duplicarlo, por eso el consumidor es idempotente.
4. El consumidor confirma el pedido y solo entonces elimina el mensaje. Si DynamoDB falla, el mensaje no se reconoce como procesado.
5. La UI consulta el estado real con un token de seguimiento aleatorio. No muestra un pago aprobado ni una confirmación inventada.

## Preparación y ejecución local

### Requisitos

- Node.js **24.19.0** y npm; versión de Node indicada también en `.nvmrc`.
- Docker en funcionamiento y una instancia LocalStack autorizada y accesible en `http://127.0.0.1:4566`.
- Terraform **1.17.2**, en el PATH, si vas a gestionar infraestructura; versión en `.terraform-version` y provider AWS **6.74.0** fijado por lockfile.
- Git; GitHub CLI autenticada solo si vas a publicar o consultar ejecuciones remotas.

Este repositorio **no instala ni cambia tu licencia de LocalStack**. Sigue la documentación oficial de instalación/autenticación. No descargues una versión antigua para eludirla. Comprueba Docker con `docker info`, no solo con `docker --version`.

```powershell
git clone https://github.com/cris-code20/nexus-store.git
cd nexus-store
npm ci --ignore-scripts
npm run build
npm start
```

- Tienda: **http://127.0.0.1:4310**.
- Admin: **http://127.0.0.1:4310/admin**.
- Desarrollo con recarga: `npm run dev`, web en **http://127.0.0.1:5180** y API en **4310**.
- Detener: `Ctrl+C`. No ejecutes `npm start` y `npm run dev` a la vez.

**Por qué `npm ci`:** instala el árbol del lockfile y detecta discrepancias; no resuelve versiones nuevas como una actualización. Se desactivan lifecycle scripts en CI y en la instalación anterior porque el build actual funciona así; si una dependencia futura los necesita, revísala explícitamente.

### Dos modos de arranque

| Modo | Variables | Responsabilidad |
|---|---|---|
| `bootstrap` (compatibilidad local) | Sin variables, prefijo `nexus-dev-` | Crea recursos ausentes y siembra datos de demostración. Mantiene funcionando el laboratorio anterior. |
| `terraform` (infraestructura declarada) | `NEXUS_INFRA_MODE=terraform` y prefijo explícito | Solo verifica los recursos ya creados por Terraform y siembra datos ausentes. Si falta un recurso o el contrato es incompatible, falla: no oculta el problema creándolo por su cuenta. |

Las variables se configuran en la terminal; no hay carga automática de un archivo `.env`. Los SDK usan credenciales ficticias `test/test`, región `us-east-1` y endpoints locales explícitos. No usan tu perfil AWS real.

## Terraform: infraestructura reproducible

### 1. Revisar y crear un entorno nuevo

Ejecuta desde la raíz del repositorio, con LocalStack ya funcionando:

```powershell
terraform -chdir=infra/localstack init -lockfile=readonly
terraform -chdir=infra/localstack fmt -check -recursive
terraform -chdir=infra/localstack validate
terraform -chdir=infra/localstack test
terraform -chdir=infra/localstack plan -out=local.tfplan
terraform -chdir=infra/localstack apply local.tfplan
terraform -chdir=infra/localstack output
```

**Por qué plan y apply separados:** el plan permite revisar exactamente qué va a cambiar; apply ejecuta ese plan revisado. El plan contiene información de configuración/estado y no debe subirse a Git ni a artefactos.

El prefijo predeterminado es **`nexus-test-iac-`**, separado de los recursos anteriores **`nexus-dev-`**. No cambies el prefijo después de aplicar sobre el mismo state sin revisar: podrías planificar reemplazos destructivos. No se realiza importación/adopción automática del entorno anterior.

| Recurso Terraform | Nombre predeterminado | Razón |
|---|---|---|
| `aws_dynamodb_table.store` | `nexus-test-iac-store` | Clave `pk`, índice sparse `outbox` por `kind`/`pk`, proyección ALL y capacidad bajo demanda. |
| `aws_s3_bucket.assets` | `nexus-test-iac-assets` | Guarda ilustraciones; `force_destroy=false` evita vaciar un bucket silenciosamente al eliminarlo. |
| `aws_sqs_queue.orders` | `nexus-test-iac-orders` | Visibilidad de 15 segundos y retención de 345600 segundos para los reintentos del laboratorio. |
| Consulta STS | Cuenta local `000000000000` | Comprobación de identidad previa a los recursos; no crea una cuenta ni un cuarto recurso. |

El provider rechaza endpoints ajenos a loopback/puerto 4566 y prefijos fuera del proyecto, fija credenciales dummy y no consulta perfiles/metadata del usuario. El control STS rechaza una cuenta distinta. Estas defensas no autorizan copiar el módulo a AWS real sin una revisión.

**Por qué las semillas no están en Terraform:** productos, precios, cupones, contraseñas y pedidos cambian durante la operación. Declararlos como infraestructura mezclaría responsabilidades y podría reponer datos editados. El seed usa inserciones condicionales y no restablece precios/stock existentes.

### 2. Arrancar contra esa infraestructura

En PowerShell, desde la raíz:

```powershell
$env:NEXUS_INFRA_MODE = 'terraform'
$env:NEXUS_RESOURCE_PREFIX = 'nexus-test-iac-'
npm run build
npm start
```

En Bash:

```bash
NEXUS_INFRA_MODE=terraform NEXUS_RESOURCE_PREFIX=nexus-test-iac- npm start
```

La primera visita al admin de ese **nuevo entorno** requiere su propia configuración. Cambiar de prefijo no traslada los datos del entorno anterior. Para volver al modo local anterior en PowerShell, detén el servidor y elimina las variables con `Remove-Item Env:NEXUS_INFRA_MODE, Env:NEXUS_RESOURCE_PREFIX` antes de iniciarlo de nuevo.

### 3. State, limpieza y datos

- Se versionan los `.tf` y `.terraform.lock.hcl`; se ignoran `.terraform/`, states, backups, planes y archivos `.tfvars` locales.
- El state relaciona configuración con recursos reales. **No lo borres para arreglar un error:** puedes perder la relación sin eliminar los recursos. No compartas un state entre entornos.
- Se usa backend local para no crear infraestructura AWS ni credenciales adicionales en este laboratorio. Para colaboración real se necesita un backend remoto protegido y control de concurrencia, fuera del alcance actual.
- `terraform plan -destroy` permite revisar una destrucción, y `terraform destroy` elimina los recursos del state. **Puede borrar la tabla con usuarios/pedidos y la cola aunque un bucket no vacío impida completar su propio borrado.** `force_destroy=false` no es una protección global ni un backup.
- La persistencia del emulador depende de sus volúmenes/configuración. Terraform no conserva pedidos después de destruir la tabla.

El smoke es deliberadamente destructivo para **entornos descartables**: crea un pedido de prueba y puede vaciar sus imágenes. Nunca lo ejecutes sobre datos que quieras conservar:

```powershell
$env:NEXUS_INFRA_MODE = 'terraform'
$env:NEXUS_RESOURCE_PREFIX = 'nexus-test-iac-'
npm run verify:terraform -- --cleanup-assets
terraform -chdir=infra/localstack destroy
```

El flag `--cleanup-assets` es un consentimiento explícito para vaciar únicamente ese bucket `nexus-test-*`; sin él no se vacía. El script deja tabla/cola/bucket a Terraform y rechaza `nexus-dev-*`. Tras un smoke con limpieza, no uses ese entorno como tienda persistente: destrúyelo o vuelve a sembrarlo antes de usarlo.

## Administrador y operación de la tienda

### Crear e iniciar sesión

1. Abre `/admin` y crea el administrador con nombre, correo y una contraseña única de **12–128 caracteres**, confirmada en el formulario.
2. Conserva las credenciales en un gestor de contraseñas. No hay contraseña predeterminada, múltiples administradores ni recuperación de contraseña.
3. En visitas posteriores usa ese correo y contraseña. La sesión expira a las 8 horas y se invalida en el servidor al salir.

La configuración es de un solo uso. Mientras siga pendiente, otra persona con acceso a esta máquina puede reclamarla: configúrala tú antes de compartir acceso. Las pruebas usan cuentas generadas en recursos temporales, nunca configuran tu administrador persistente.

### Artículos, precios e inventario

En **Artículos → Nuevo artículo**, completa código permanente (1–60 caracteres: minúsculas, números y guiones), nombre, marca, categoría, descripción, precio RD$, stock y especificaciones, una por línea. Se genera una ilustración SVG según categoría; no hay carga de fotografías.

En **Editar** puedes modificar precio y datos. Usa punto y hasta dos decimales para importes. El código no cambia y los pedidos anteriores conservan sus precios históricos. Los cambios de inventario incluyen el valor esperado para no sobrescribir una venta concurrente; si hay conflicto, actualiza y reintenta. No hay eliminación desde el panel; puedes dejar stock cero.

Si S3 falla durante la creación, el artículo queda pendiente de publicación, invisible e incomprable. Repetir **el mismo contenido** reanuda la publicación; un contenido diferente no puede apropiarse del código reservado.

### Cupones y compras de prueba

En **Descuentos** puedes crear, editar, activar/desactivar y consultar usos. Admite porcentaje o monto fijo, mínimo de compra, máximo global de usos y vencimiento opcional; las fechas locales del navegador se convierten a UTC.

En el carrito, escribe el código y pulsa **Aplicar código**. Solo se admite uno por pedido; si cambias cantidades debes volver a aplicarlo. Un código escrito pero no aplicado debe aplicarse o borrarse antes de continuar. La API rechaza códigos inválidos, agotados, vencidos o desactivados; no los ignora para cobrar más.

Usa datos inventados, por ejemplo `Cliente Demo`, `demo@example.test`, `Calle Ficticia 123`, `Ciudad Demo`. Los pedidos sí cambian stock y usos del entorno local. No hay cobros, envíos, cálculo fiscal ni cuentas de clientes.

## GitHub Actions y sus límites

### Quality: automático y sin secretos

Archivo: [`.github/workflows/quality.yml`](.github/workflows/quality.yml).

En push a `main`, pull request o dispatch: instala dependencias del lockfile, compila React, ejecuta la lista explícita de pruebas puras, valida/formatea Terraform, ejecuta sus pruebas con provider simulado y consulta avisos de dependencias de producción. Sube solamente `dist/` como artefacto temporal, **no como una web desplegada**.

**Por qué no usa `npm test`:** el comando completo necesita LocalStack. Ejecutarlo sin emulador fallaría o invitaría a sustituirlo con mocks. La lista pura ofrece feedback útil a PRs sin entregarles secretos. Las pruebas simuladas de Terraform comprueban configuración, no la integración real.

### LocalStack integration: manual y confiable

Archivo: [`.github/workflows/localstack-integration.yml`](.github/workflows/localstack-integration.yml).

Solo se permite dispatch sobre la rama confiable `main`. Arranca un contenedor efímero con imagen fijada por digest, puerto loopback, sin volúmenes ni Docker socket; habilita S3, DynamoDB, SQS y STS (este último verifica la cuenta). Aplica Terraform en `nexus-test-ci-`, ejecuta el smoke real, la suite completa y ambos flujos Chromium. Intenta destroy y quita su propio contenedor también tras errores.

Para habilitarla:

1. Crea en tu cuenta LocalStack un **CI Auth Token**, con la disponibilidad y permisos que permita tu plan; no extraigas/reutilices automáticamente tu token personal de desarrollo.
2. Guárdalo en GitHub **Settings → Secrets and variables → Actions → New repository secret**, con nombre **`LOCALSTACK_AUTH_TOKEN`**. Nunca lo pegues en el README, código, variables `.tf` o chat.
3. Abre **Actions → LocalStack integration → Run workflow**, selecciona `main` y revisa el resultado real.

Sin ese secreto la ejecución manual falla explícitamente antes de arrancar Docker. No se marca como integración aprobada. Los minutos, cuotas de Actions y licencia de LocalStack dependen de las cuentas; no se contrata un plan automáticamente. No hacen falta claves de AWS real.

**Por qué estas protecciones:** permisos `contents: read`, checkout sin credenciales persistidas, SHA completos verificados, token limitado al paso de arranque, integración fuera de PRs no confiables y artefactos con lista explícita reducen el riesgo de filtrar credenciales. No convierten código no revisado en código seguro: revisa cambios ejecutables antes de fusionarlos a `main`.

## Pruebas y evidencias

```powershell
npm run test:pure
npm test
npm run build
npx playwright install chromium
npm run test:e2e
npm run test:e2e:admin
npm audit
terraform -chdir=infra/localstack test
```

Verificación local de esta entrega: **76 pruebas aprobadas**, build correcto, ambos E2E aprobados, **21 pruebas de configuración Terraform aprobadas** y ciclo real de infraestructura/smoke/limpieza comprobado. El escaneo previo al push no detectó secretos. La [primera ejecución remota de Quality](https://github.com/cris-code20/nexus-store/actions/runs/46332465262) terminó correctamente en GitHub-hosted Ubuntu. La integración remota completa sigue requiriendo su CI Auth Token y un dispatch: ese resultado no se sustituye con Quality.

- **Puras:** dinero, validación, carrito, respuestas y contratos del panel; no necesitan emulador.
- **Integración:** SDK contra LocalStack con prefijos únicos, transacciones, concurrencia, stock, cupones, seguridad y modo Terraform.
- **E2E:** navegador real, catálogo/imágenes, admin, precios y compra con cupón; lectura directa de pedido, stock y contador de usos.
- **Terraform mock:** 21 casos de configuración y rechazo de parámetros peligrosos. No son 21 despliegues reales.
- **Terraform real:** se comprobó un entorno aislado creado por apply, esquema y recursos exactos, plan sin cambios, checkout idempotente confirmado por SQS, limpieza y destroy con ausencia posterior verificada. También se comprobó que un bucket no vacío rechaza su borrado.

Las pruebas guardan informes sanitizados/capturas en `test-results/`, excluido de Git. No contienen contraseñas, cookies o tokens privados en los informes JSON. Los pedidos de esas pruebas pertenecen a recursos temporales ya eliminados, no a tu catálogo persistente. Un audit limpio es un resultado temporal, no una auditoría completa de seguridad.

Revisa [Actions](https://github.com/cris-code20/nexus-store/actions) para conocer el estado remoto: **archivos subidos, Quality aprobado e integración completa aprobada son tres resultados distintos**. No se afirma que la integración remota pasó antes de configurar su secreto y ejecutar el workflow.

## Git, secretos y mantenimiento

Se suben código, tests, documentación, workflows y lockfiles. **No** se suben `node_modules`, `dist`, credenciales, `.env`, datos de LocalStack, reportes, states o planes. La cuenta admin vive en DynamoDB, no en el repositorio. `.gitattributes` usa LF para reducir diferencias Windows/Linux.

Para cambios futuros:

```powershell
git checkout -b feat/mi-cambio
# Editar código, tests y documentación; ejecutar las comprobaciones.
git add <archivos-revisados>
git commit -m "feat: describir el cambio"
git push -u origin HEAD
gh pr create --base main
```

Revisa el diff, el plan de infraestructura y los checks antes de fusionar. No uses `git add .` sin revisar archivos ignorados/sensibles. No cambies un pin a `latest` solo para resolver un error; investiga y valida una versión específica. Los SHA fijados necesitan mantenimiento deliberado.

## Problemas frecuentes

| Síntoma | Qué revisar y por qué |
|---|---|
| `terraform` no se reconoce | Instálalo desde HashiCorp y añade su directorio al PATH; comprueba `terraform version`. En Windows, una instalación local puede requerir abrir otra terminal o ajustar el PATH de esa sesión. |
| SDK/Terraform no conectan | Comprueba Docker, salud de LocalStack y puerto 4566. No cambies el endpoint a AWS real ni uses claves reales para intentar arreglarlo. |
| Modo Terraform dice que falta un recurso | Ejecuta/revisa apply con el mismo prefijo y state. El arranque no crea infraestructura por detrás. |
| Recurso ya existe durante apply | Puede pertenecer al entorno anterior o a otro state. Detente, identifica su propietario y decide una adopción explícita; no borres ni importes automáticamente. |
| Timeout intermitente | LocalStack puede pausar al guardar snapshots. Revisa logs sanitizados, salud y estado real antes de reintentar escrituras. No supongas que un timeout implica que no hubo commit. |
| `BucketNotEmpty` en destroy | Es la protección del bucket, no un fallo para eludir con `force_destroy=true`. Revisa qué datos conservar. El resto del destroy puede haber avanzado. |
| Admin o catálogo diferentes | Confirma prefijo y variables del servidor; cada namespace tiene datos propios. No hay migración automática entre ellos. |
| Quality verde, compra no comprobada | Quality no inicia LocalStack. Revisa la integración manual y su secreto por separado. |
| Cambiaste backend pero ves rutas antiguas | Reinicia solo el proceso de la app: recompilar React no recarga módulos de un servidor Node ya iniciado. |

## Documentación y próximos pasos

```text
web/                        React, tienda y panel administrativo
server/                     API, auth, productos, descuentos y worker
scripts/verify-terraform.mjs Smoke real sobre recursos Terraform ya existentes
infra/localstack/           Provider, recursos, outputs, lockfile y tests mock
.github/workflows/          Quality e integración manual
```

- [Terraform y verificación](docs/terraform.md).
- [CI, confianza y pins verificados](docs/ci.md).
- [Contratos del administrador](docs/admin-backend.md) y [formularios](docs/admin-ui.md).
- [Reglas de descuentos](docs/discounts.md), [backend inicial](docs/backend.md), [frontend inicial](docs/frontend.md) y [alcance](docs/SCOPE.md).

Antes de producción faltan, entre otros, HTTPS, identidad/recuperación de cuentas, políticas IAM reales de mínimo privilegio, backups probados, gestión de secretos, observabilidad, permisos de despliegue y revisión de seguridad. La cookie local HTTP y el primer setup no son apropiados para exponer esta app públicamente. Una migración a AWS real sería otro proyecto con presupuesto y autorización explícitos.

### Referencias oficiales

- [Terraform: ciclo de trabajo](https://developer.hashicorp.com/terraform/cli/run) y [lockfile](https://developer.hashicorp.com/terraform/language/files/dependency-lock).
- [Provider AWS: endpoints personalizados](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/guides/custom-service-endpoints).
- [LocalStack: Terraform](https://docs.localstack.cloud/aws/integrations/infrastructure-as-code/terraform/) y [CI](https://docs.localstack.cloud/aws/ci-pipelines/best-practices/).
- [GitHub: uso seguro de Actions](https://docs.github.com/en/actions/reference/security/secure-use).

# Terraform de NEXUS: recursos, propiedad y verificación

## Responsabilidad

`infra/localstack/` declara exclusivamente tres recursos compatibles con AWS dentro de LocalStack: tabla DynamoDB con índice outbox, bucket S3 y cola SQS. Terraform no contiene productos, precios, cupones, administradores, sesiones ni pedidos. La aplicación los administra mediante su SDK.

**Por qué:** separar infraestructura de datos evita que un apply reescriba el inventario editado, exponga hashes de contraseñas en el state o mezcle cambios de código con operación de la tienda.

## Versiones y contrato

- Terraform `1.17.2`; archivo raíz `.terraform-version`.
- Provider `hashicorp/aws` `6.74.0`; `.terraform.lock.hcl` incluye hashes de Linux amd64 y Windows amd64.
- Región fija `us-east-1`; credenciales ficticias `test/test`, token ficticio y sin lectura de perfiles/metadata del usuario.
- Endpoint predeterminado `http://127.0.0.1:4566`; solo loopback HTTP en ese puerto, sin credenciales, path, query ni fragmento.
- Prefijo predeterminado `nexus-test-iac-`. Solo se admiten nombres del proyecto y longitud compatible con S3.
- Consulta STS con postcondición de cuenta `000000000000`; los recursos dependen de ella.

Se desactiva el descubrimiento automático de cuenta del provider para evitar la ruta de S3 Control con hostname prefijado observada en esta versión. La consulta STS explícita mantiene el control de cuenta en loopback. S3 usa path style. Los endpoints de DynamoDB, S3, S3 Control, SQS, STS e IAM son explícitos; no se heredan endpoints AWS del ambiente.

| Recurso | Configuración relevante | Motivo |
|---|---|---|
| DynamoDB | `pk` string HASH, capacidad bajo demanda | El laboratorio usa claves prefijadas y no administra capacidad provisionada. |
| GSI `outbox` | HASH `kind`, RANGE `pk`, proyección ALL | Permite consultar eventos pendientes sin escanear pedidos. |
| S3 | `force_destroy=false` | No vacía contenido automáticamente al eliminar el bucket. No protege los otros recursos de un destroy. |
| SQS | Visibilidad 15 segundos, retención 345600 segundos | Mantiene mensajes disponibles para recuperación/reintentos del worker. |

Los outputs son prefijo, endpoint y nombres de tabla/bucket/cola más URL de cola normalizada a loopback. No contienen credenciales ni datos de aplicación.

## Uso normal, desde la raíz

Con Terraform en el PATH y LocalStack autorizado funcionando:

```powershell
terraform -chdir=infra/localstack init -lockfile=readonly
terraform -chdir=infra/localstack fmt -check -recursive
terraform -chdir=infra/localstack validate
terraform -chdir=infra/localstack test
terraform -chdir=infra/localstack plan -out=local.tfplan
terraform -chdir=infra/localstack apply local.tfplan
terraform -chdir=infra/localstack output
```

Revisa el plan antes de apply. `terraform test` usa `mock_provider`: valida configuración y parámetros peligrosos, no prueba servicios. `init` sí necesita descargar/verificar el provider.

Para arrancar la tienda contra esos recursos en PowerShell:

```powershell
$env:NEXUS_INFRA_MODE = 'terraform'
$env:NEXUS_RESOURCE_PREFIX = 'nexus-test-iac-'
npm run build
npm start
```

El modo Terraform verifica tabla/GSI, bucket y atributos de cola. Si falta infraestructura falla; no llama a CreateTable/CreateBucket/CreateQueue como alternativa. Después siembra únicamente productos ausentes y sus ilustraciones, preservando precios, stock y otros registros existentes.

El modo `bootstrap` queda disponible para el laboratorio anterior con `nexus-dev-`. No se ha importado ni destruido esa infraestructura. Cambiar un prefijo sobre un state existente puede planificar reemplazos; no es una migración de datos.

## Verificación real ejecutada

Además de `fmt`, `validate` y **21 pruebas mock aprobadas**, se verificó un namespace nuevo `nexus-test-tf-3c7b022f-` con state aislado fuera del proyecto:

1. Plan y apply de tres recursos nuevos.
2. Lectura real de STS, tabla y GSI, bucket y atributos SQS; outputs comprobados.
3. Plan posterior con código de salida 0 y sin diferencias.
4. Smoke HTTP con la aplicación en modo Terraform: catálogo DynamoDB, SVG S3, creación y repetición idempotente de un pedido, lectura directa del descuento de stock/outbox y confirmación del worker por SQS.
5. Limpieza explícita de diez imágenes del bucket descartable; no se borraron recursos desde la app.
6. Nuevo plan sin diferencias después de operar la aplicación: los datos no se administran como infraestructura.
7. Prueba deliberada de borrado de bucket no vacío: falló con `BucketNotEmpty` y el objeto de prueba permaneció. Se retiró después solo ese objeto.
8. Destroy mediante el mismo state y prefijo: tres recursos eliminados. Lecturas posteriores confirmaron ausencia y state sin recursos. `nexus-dev-*` permaneció intacto.

Ese namespace ya no existe. El pedido de prueba no está retenido como pedido de desarrollo. Los states/planes de la comprobación no forman parte del repositorio.

Para repetir el smoke sobre un entorno **descartable** creado por Terraform:

```powershell
$env:NEXUS_INFRA_MODE = 'terraform'
$env:NEXUS_RESOURCE_PREFIX = 'nexus-test-iac-'
npm run verify:terraform -- --cleanup-assets
```

Esto hace una compra y el flag autoriza vaciar su bucket de imágenes en `finally`, incluso si la comprobación falla. No apunta a `nexus-dev-*`. No lo uses con datos que quieras conservar. Deja tabla, bucket y cola para Terraform. Sin el flag, las imágenes se conservan.

## State y limpieza segura

Los `.tf` y el lockfile se versionan. Se ignoran states, backups, planes, `.terraform/` y variables locales. El state local no es un backup de pedidos; consérvalo mientras administres el entorno. No lo subas a Git ni lo elimines para ocultar un conflicto. Un backend remoto con permisos y concurrencia es una mejora futura, no un requisito AWS introducido por este laboratorio.

`terraform plan -destroy` es una revisión; `terraform destroy` sí elimina datos de la tabla y mensajes de la cola. Un fallo `BucketNotEmpty` puede ocurrir después de que otros recursos ya se borraron: no hay rollback global. No se automatiza adopción/importación del desarrollo ni se cambia su licencia/contenedor/volumen.

## Referencias

- [Flujo Terraform CLI](https://developer.hashicorp.com/terraform/cli/run)
- [Lockfile](https://developer.hashicorp.com/terraform/language/files/dependency-lock)
- [Mock providers](https://developer.hashicorp.com/terraform/language/tests/mocking)
- [Provider AWS 6.74.0](https://registry.terraform.io/providers/hashicorp/aws/6.74.0/docs)
- [LocalStack y Terraform](https://docs.localstack.cloud/aws/integrations/infrastructure-as-code/terraform/)

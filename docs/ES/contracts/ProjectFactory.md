# Contrato ProjectFactory

## 🎯 Propósito y Función

ProjectFactory es un **registro de visibilidad para proyectos comunitarios**: da a un proyecto (por ejemplo un gallinero comunitario o un taller compartido) un registro público con su contenido, su meta, su estado y un enlace a la colección de acciones valiosas que le pertenece. Las cohortes de inversores y las ofertas de la tienda apuntan a un proyecto por su id; el proyecto no apunta de vuelta.

**No retiene fondos, no tiene escrow ni lógica de hitos.** Invertir en un proyecto se hace mediante cohortes (ver [InvestmentCohortManager](InvestmentCohortManager.md) y [CohortRegistry](CohortRegistry.md)), y nada aquí promete retornos. Se despliega un ProjectFactory por comunidad (constructor `(manager, communityId)`, `communityId` es inmutable).

Estado: implementado (código: `contracts/modules/ProjectFactory.sol`). No es un contrato de crowdfunding.

## 🏗️ Arquitectura Central

```solidity
enum ProjectStatus { Draft, Active, Completed, Cancelled }

struct Project {
    address creator;        // quien lo registró (admin o timelock)
    string cid;             // identificador IPFS de la descripción del proyecto
    address token1155;      // colección opcional de acciones valiosas / NFT, address(0) = ninguna
    bool active;            // siempre igual a status == Active
    uint256 communityId;
    uint256 goal;           // meta informativa en la unidad mínima del token de pago, 0 = sin especificar
    ProjectStatus status;
}

mapping(uint256 => Project) public projects;   // el getter devuelve los 7 campos (los primeros cinco conservan su posición)
uint256 public lastId;
// hasta 8 enlaces por proyecto (MAX_LINKS), cada uno de máximo 256 bytes (MAX_LINK_BYTES), vía getProject
```

`goal` es informativa; nada rastrea el fondeo contra ella.

## ⚙️ Funciones Clave y Lógica

Todas las escrituras son `restricted` (ADMIN de AccessManager): el admin en modo Admin-managed, el timelock de la comunidad en modo Governance-managed. Una wallet cualquiera revierte con `AccessManagedUnauthorized`. No hay un rol nuevo.

- `create(cid, token1155, goal, links, initialStatus)`: registra un proyecto; `initialStatus` debe ser `Draft` o `Active`. El antiguo `create(cid, token1155)` de dos argumentos ya no existe. Requiere un `cid` no vacío, un `token1155` que sea cero o un contrato, y enlaces válidos. Emite `ProjectCreated(id, creator, cid, token1155, communityId)` y `ProjectDetailsSet(id, cid, token1155, goal, links, status)`.
- `updateProject(id, cid, token1155, goal, links)`: solo para proyectos `Draft` o `Active`; emite `ProjectDetailsSet`.
- `setProjectStatus(id, next)`: las transiciones permitidas son `Draft -> Active`, `Draft -> Cancelled`, `Active -> Completed`, `Active -> Cancelled`; `Completed` y `Cancelled` son terminales (de lo contrario `InvalidInput("Invalid status transition")`). Emite `ProjectStatusChanged(id, old, new)`.
- `getProject(id)`: devuelve el proyecto y sus enlaces; un id desconocido revierte `InvalidInput("Unknown project")`.

## 🛡️ Características de Seguridad

- Solo la vía de autoridad de la comunidad puede registrar o cambiar proyectos; el registro no puede mover fondos.
- Almacenamiento acotado: como máximo 8 enlaces de 256 bytes cada uno.
- La máquina de estados impide reabrir un proyecto completado o cancelado; el historial del proyecto queda visible mediante eventos.
- La matriz de acceso del despliegue lista a ProjectFactory como no cableado explícitamente, así que sus funciones restringidas usan el valor por defecto de AccessManager (ADMIN); ver [Matriz función-rol de acceso](../guides/Access-Role-Matrix.md).

ProjectFactory no forma parte del interruptor de pausa (SHI-284): no maneja fondos.

## 🔗 Puntos de Integración

- **Cohortes**: una cohorte declara un `projectId` al crearse su ronda, o ninguno cuando cubre todo el emprendimiento. Un proyecto puede tener varias cohortes. Las reglas de fondeo, recuperación y liberación viven en los contratos de cohortes.
- **Ofertas de la tienda**: una oferta de StoreCatalog lleva un `projectId`; sus ventas pagan a las cohortes de ese proyecto y a las generales. Cerrar o cancelar un proyecto no cambia lo que se adeuda a sus inversores.
- **Acciones valiosas / colecciones**: `token1155` vincula una colección opcional del proyecto.
- **Indexador y Manager**: el indexador proyecta `ProjectCreated`; los eventos adicionales todavía no se proyectan, y el panel de proyectos del Manager aún llama al `create` de dos argumentos eliminado.

> **No construido:** los proyectos no generan automáticamente ofertas de la tienda, unidades de housing ni cohortes. Una sola propuesta de gobernanza puede crear un proyecto y abrir su ronda.

> **Fondos:** la liberación de capital por hitos existe en las rondas de [InvestmentCohortManager](InvestmentCohortManager.md), no en este registro. Nada en ProjectFactory retiene ni libera fondos.

## 🎛️ Ejemplo de Configuración

```solidity
// Propuesta de gobernanza, o el admin en modo Admin-managed
string[] memory links = new string[](1);
links[0] = "ipfs://<project-site>";

uint256 id = projectFactory.create(
    "ipfs://<project-description>",   // cid
    address(0),                       // sin colección
    50_000e6,                         // meta informativa en unidades de USDC
    links,
    ProjectFactory.ProjectStatus.Draft
);

projectFactory.setProjectStatus(id, ProjectFactory.ProjectStatus.Active);
```

## 📈 Lo que este registro no es

- No es un vehículo de fondeo: no hay depósito, no se acuña aquí ningún token de inversionista y no hay reparto de ingresos.
- No es garantía de ningún resultado: la `goal` y el `status` de un proyecto son datos publicados por la comunidad, no promesas de retorno. El capital colocado en cohortes está en riesgo.

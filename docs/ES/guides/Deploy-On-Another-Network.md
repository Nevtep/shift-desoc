# Desplegar en otra red

Cómo llevar un despliegue nuevo de Shift a otra red EVM, con Arbitrum Sepolia como ejemplo. Los pasos del despliegue están en la [lista de verificación del redespliegue](./Base-Sepolia-Redeploy-Checklist.md); esta guía solo enumera lo que cambia.

**Todavía nadie ha desplegado Shift en Arbitrum.** Los scripts, el indexador y el Manager solo se iniciaron con Arbitrum Sepolia seleccionada, sin enviar transacciones. El primer despliegue real es la prueba.

## Estado de Arbitrum (comprobado el 2026-12-20)

| Red | Contratos de Safe v1.5.0 | ¿Puede recibir un despliegue? |
| --- | --- | --- |
| Arbitrum Sepolia | Tres de los cuatro. Falta `TokenCallbackHandler` | **No, hasta que alguien lo publique** |
| Arbitrum One | Los cuatro, con el código esperado | Allí no falta nada, pero los scripts de despliegue la rechazan porque es una red de producción |

**Los scripts de Shift no publican `TokenCallbackHandler`.** Se detienen antes de su primera transacción e indican que falta. Cualquier cuenta con un poco de ETH en Arbitrum Sepolia puede publicarlo, una sola vez, con la [singleton factory](https://github.com/safe-global/safe-singleton-factory) oficial de Safe, que ya existe allí. La dirección no depende de quién lo envíe. Desde la raíz de este repositorio, con `pnpm install` hecho:

```bash
INIT_CODE=$(jq -r .bytecode node_modules/@safe-global/safe-smart-account/build/artifacts/contracts/handler/TokenCallbackHandler.sol/TokenCallbackHandler.json)
cast send 0x914d7Fec6aaC8cd542e72Bca78B30650d45643d7 "$(cast to-uint256 0)${INIT_CODE#0x}" \
  --rpc-url https://sepolia-rollup.arbitrum.io/rpc --account <name>
# debe imprimir 0xcbc723172700efa52cc33ee26c7fc7e284edc8097f9dc307857fe525fec98cd8
cast keccak $(cast code 0x54e86d004d71a8D2112ec75FaCE57D730b0433F3 --rpc-url https://sepolia-rollup.arbitrum.io/rpc)
```

El comando usa el bytecode del paquete de Safe y unas 621.000 unidades de gas. Se probó en un nodo local, y en Arbitrum Sepolia solo como lectura: la factory respondió con la dirección correcta. Nadie lo ha enviado todavía. La otra forma es publicar todos los contratos desde el repositorio de Safe, como explica su [sección Deploy](https://github.com/safe-global/safe-smart-account/tree/v1.5.0#deploy). Después no cambia nada en el código de Shift.

## 1. Qué saber antes

- Un despliegue vive en una sola red. Sus contratos, su indexador, su base de datos y su Manager van juntos. Las comunidades no se mueven entre redes.
- `config/networks.json` es la única lista de redes: `base_sepolia` (por defecto), `base`, `arbitrum_sepolia`, `arbitrum_one`, `sepolia` y `ethereum`. Una red desconocida se rechaza.
- Todos los scripts que envían transacciones rechazan las redes de producción (`base`, `arbitrum_one`, `ethereum`), también con un `--network` explícito. Los scripts de despliegue rechazan además las que no tienen límites de tarifas (`sepolia`).

## 2. Desplegar los contratos

Siga las secciones 1 a 3 de la lista de verificación con estos cambios:

| Variable | Valor para Arbitrum Sepolia |
| --- | --- |
| `HARDHAT_NETWORK` | `arbitrum_sepolia`, en la terminal o en `.env`. En `.env` se aplica a todos los scripts que se ejecuten sin `--network` |
| `RPC_ARBITRUM_SEPOLIA` | Dirección del RPC. Sin ella se usa el nodo público |
| `PRIVATE_KEY` | Un deployer con ETH en Arbitrum Sepolia |
| `TREASURY_STABLE_TOKEN`, `SUPPORTED_TOKENS` | El USDC de esa red, en `config/networks.json` |
| `COMMERCE_ARBITRATOR`, `INVESTMENT_ARBITRATOR`, `WORK_OFFERS_ARBITRATOR` | Contratos de esa red. Deje sin definir lo que no tenga árbitro allí |
| `MAX_FEE_PER_GAS_GWEI` | Opcional, hasta 0,1. `MAX_PRIORITY_FEE_PER_GAS_GWEI` debe ser 0: Arbitrum ignora las propinas. Los límites también se aplican sin estas variables, y los scripts no envían mientras la tarifa base sea mayor |

```bash
export HARDHAT_NETWORK=arbitrum_sepolia
pnpm deploy:shared-infra
jq -r .startBlock deployments/arbitrum_sepolia.json   # anótelo para el indexador
pnpm deploy:community-stack
pnpm deploy:wire-community
pnpm deploy:verify-community
```

Un despliegue completo usa unos 95 millones de gas, así que en el límite de 0,1 gwei cuesta unos 0,01 ETH. Arbitrum también cobra como gas la publicación en Ethereum, así que cabe esperar algo más.

## 3. Indexador

Use un servicio nuevo y una **base de datos vacía**. Los ids de comunidad empiezan en 1 en cada red, así que dos redes en una misma base se mezclarían.

| Variable | Valor |
| --- | --- |
| `PONDER_NETWORK` | `arbitrum_sepolia` |
| `RPC_ARBITRUM_SEPOLIA` | RPC que sirva `eth_getLogs` |
| `COMMUNITY_REGISTRY_ADDRESS` | `communityRegistry` de `deployments/arbitrum_sepolia.json` |
| `COMMUNITY_REGISTRY_START_BLOCK` | El bloque anotado en la sección 2 |
| `COMMUNITY_REGISTRY_CHAIN_ID` | Opcional. Si se define, `421614` |
| `TREASURY_TRACKED_TOKENS` | El USDC de la red |
| `DATABASE_URL` | La base de datos vacía |

El indexador no se inicia si el RPC responde por una red distinta de `PONDER_NETWORK`, o si no responde.

## 4. Manager

| Variable | Valor |
| --- | --- |
| `NEXT_PUBLIC_CHAIN_IDS` | `421614`. Una red de producción solo funciona si figura aquí. Las direcciones de los contratos de abajo pertenecen a la primera red de prueba de la lista, o a una red de producción que figure sola. El Manager lee y escribe solo en esa red: a una wallet que está en otra, figure o no, le pide que cambie y no envía nada |
| `NEXT_PUBLIC_RPC_ARBITRUM_SEPOLIA` | RPC para el navegador, con una clave limitada a su dominio. Conviene que acepte `eth_getLogs` de 10.000 bloques (ver abajo) |
| `RPC_ARBITRUM_SEPOLIA` | RPC para el servidor |
| `NEXT_PUBLIC_COMMUNITY_REGISTRY` y las demás direcciones | Las líneas que imprimió `deploy:shared-infra` |
| `NEXT_PUBLIC_GRAPHQL_URL`, `GRAPHQL_URL`, `NEXT_PUBLIC_INDEXER_API_URL`, `INDEXER_API_URL` | El indexador de la sección 3 |

Vuelva a compilar después de cambiarlas: los valores `NEXT_PUBLIC_` quedan fijos al compilar.

**Límite del RPC.** Tres búsquedas leen eventos de varios días: reanudar un despliegue desde otro navegador, la lista de sus comunidades cuando el indexador no responde, y las operaciones con demora. El Manager se adapta a los nodos que entregan menos bloques por consulta. Cuando una búsqueda tardaría más de un minuto, se detiene e indica la variable que hay que definir. El nodo público de Base Sepolia entrega solo 200 bloques, así que para ellas `NEXT_PUBLIC_RPC_BASE_SEPOLIA` necesita otro nodo. El historial de roles previo a un traspaso no tiene ese límite: muestra su progreso y continúa.

**Wallet en otra red.** El Manager no envía nada hasta que la wallet esté en la red seleccionada aquí, e indica cuál es.

**Otra cuenta en la wallet.** La cuenta que inicia un despliegue lo firma completo. Si el usuario selecciona otra, el Manager sigue pidiendo la firma de esa cuenta. Si la wallet no lo permite, o si otra cuenta intenta reanudarlo, no se envía nada y el Manager indica qué cuenta seleccionar.

Para comprobarlo, abra el Manager. Nombra a Arbitrum Sepolia, los enlaces de las transacciones abren `sepolia.arbiscan.io` y los importes usan la moneda de la red. Safe{Wallet} no sirve Arbitrum Sepolia, así que el enlace no aparece.

Para volver a Base Sepolia, restaure los valores anteriores y vuelva a compilar. Sus comunidades se ven igual que antes.

## 5. Agregar una red a la lista

1. Agréguela a `config/networks.json`, con datos de la documentación oficial de la red, Circle (USDC), Chainlink (wrapper de VRF) y Safe. Los comentarios del archivo explican cada campo. Use `null` para lo que la red no tenga: sin `juryVrf` no se puede desplegar ninguna comunidad.
2. Elija sus límites de tarifas a partir de la tarifa base que observe y escriba el motivo en `_comment.fees`.
3. Agregue sus contratos de Safe v1.5.0 a `config/safe-deployments.json`.
4. Agregue su definición para la billetera en `packages/shared/src/wagmi.ts` y sus dos variables de RPC en `packages/shared/src/env.ts`. Una prueba falla mientras falte alguna.
5. Mida cuánto tarda un bloque. `juryVrf.confirmations` son bloques, no tiempo.

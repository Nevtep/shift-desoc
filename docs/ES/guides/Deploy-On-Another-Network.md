# Desplegar en otra red

Cómo llevar un despliegue nuevo de Shift a otra red EVM, con Arbitrum Sepolia como ejemplo. Los pasos del despliegue están en la [lista de verificación del redespliegue](./Base-Sepolia-Redeploy-Checklist.md); esta guía solo enumera lo que cambia.

**Todavía nadie ha desplegado Shift en Arbitrum.** Los scripts, el indexador y el Manager solo se iniciaron con Arbitrum Sepolia seleccionada, sin enviar transacciones. El primer despliegue real es la prueba.

## 1. Qué saber antes

- Un despliegue vive en una sola red. Sus contratos, su indexador, su base de datos y su Manager van juntos. Las comunidades no se mueven entre redes.
- `config/networks.json` es la única lista de redes: `base_sepolia` (por defecto), `base`, `arbitrum_sepolia`, `arbitrum_one`, `sepolia` y `ethereum`. Una red desconocida se rechaza.
- Los scripts de despliegue rechazan las redes de producción (`base`, `arbitrum_one`, `ethereum`) y también las que no tienen límites de tarifas (`sepolia`).
- **En Arbitrum Sepolia aún falta un contrato de Safe**, `TokenCallbackHandler` (`0x54e86d004d71a8D2112ec75FaCE57D730b0433F3`). El despliegue se detiene antes de la primera transacción e indica cuál falta. Alguien debe publicarlo allí con la [singleton factory](https://github.com/safe-global/safe-singleton-factory) de Safe, que le da la misma dirección. Después no hay que cambiar código. Para comprobarlo:

```bash
cast code 0x54e86d004d71a8D2112ec75FaCE57D730b0433F3 --rpc-url https://sepolia-rollup.arbitrum.io/rpc   # 0x significa que falta
```

## 2. Desplegar los contratos

Siga las secciones 1 a 3 de la lista de verificación con estos cambios:

| Variable | Valor para Arbitrum Sepolia |
| --- | --- |
| `HARDHAT_NETWORK` | `arbitrum_sepolia`. Expórtela en la terminal: Hardhat la lee antes que `.env` |
| `RPC_ARBITRUM_SEPOLIA` | Dirección del RPC. Sin ella se usa el nodo público |
| `PRIVATE_KEY` | Un deployer con ETH en Arbitrum Sepolia |
| `TREASURY_STABLE_TOKEN`, `SUPPORTED_TOKENS` | El USDC de esa red, en `config/networks.json` |
| `COMMERCE_ARBITRATOR`, `INVESTMENT_ARBITRATOR`, `WORK_OFFERS_ARBITRATOR` | Contratos de esa red. Deje sin definir lo que no tenga árbitro allí |
| `MAX_FEE_PER_GAS_GWEI` | Opcional, hasta 0,1. `MAX_PRIORITY_FEE_PER_GAS_GWEI` debe ser 0: Arbitrum ignora las propinas |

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

## 4. Manager

| Variable | Valor |
| --- | --- |
| `NEXT_PUBLIC_CHAIN_IDS` | `421614`. Una red de producción solo funciona si figura aquí |
| `NEXT_PUBLIC_RPC_ARBITRUM_SEPOLIA` | RPC para el navegador, con una clave limitada a su dominio |
| `RPC_ARBITRUM_SEPOLIA` | RPC para el servidor |
| `NEXT_PUBLIC_COMMUNITY_REGISTRY` y las demás direcciones | Las líneas que imprimió `deploy:shared-infra` |
| `NEXT_PUBLIC_GRAPHQL_URL`, `GRAPHQL_URL`, `NEXT_PUBLIC_INDEXER_API_URL`, `INDEXER_API_URL` | El indexador de la sección 3 |

Vuelva a compilar después de cambiarlas: los valores `NEXT_PUBLIC_` quedan fijos al compilar.

Para comprobarlo, abra el Manager. Nombra a Arbitrum Sepolia, los enlaces de las transacciones abren `sepolia.arbiscan.io` y los importes usan la moneda de la red. Safe{Wallet} no sirve Arbitrum Sepolia, así que el enlace no aparece.

Para volver a Base Sepolia, restaure los valores anteriores y vuelva a compilar. Sus comunidades se ven igual que antes.

## 5. Agregar una red a la lista

1. Agréguela a `config/networks.json`, con datos de la documentación oficial de la red, Circle (USDC), Chainlink (wrapper de VRF) y Safe. Los comentarios del archivo explican cada campo. Use `null` para lo que la red no tenga: sin `juryVrf` no se puede desplegar ninguna comunidad.
2. Elija sus límites de tarifas a partir de la tarifa base que observe y escriba el motivo en `_comment.fees`.
3. Agregue sus contratos de Safe v1.5.0 a `config/safe-deployments.json`.
4. Agregue su definición para la billetera en `packages/shared/src/wagmi.ts` y sus dos variables de RPC en `packages/shared/src/env.ts`. Una prueba falla mientras falte alguna.
5. Mida cuánto tarda un bloque. `juryVrf.confirmations` son bloques, no tiempo.

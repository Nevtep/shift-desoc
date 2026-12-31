# Wizard de despliegue: fundadores y tokens iniciales de gobernanza

Una comunidad cuyo MembershipToken tiene suministro total 0 no tiene a nadie que pueda votar, proponer ni alcanzar quorum. Una vez que la autoridad pasa a Gobernanza no se puede reparar. Por eso el wizard de despliegue del Manager pide fundadores y una cantidad inicial de tokens antes de desplegar.

## El paso de Fundadores

El paso aparece justo despues de elegir el modo de autoridad.

| Campo | Regla |
| --- | --- |
| Wallets fundadoras | Direcciones `0x` separadas por coma o salto de linea. Los duplicados (sin distinguir mayusculas) se unifican. Maximo 13, porque todos se dan de alta en una sola transaccion. |
| Cantidad inicial de tokens por wallet | Tokens enteros, mayor que cero. La misma cantidad va a cada fundador y a la wallet de despliegue. |

- La wallet de despliegue siempre recibe la misma cantidad, aunque no figure en la lista. Incluirla no causa problema.
- **Administrada por gobernanza**: el wizard bloquea Siguiente hasta que haya al menos una wallet fundadora y una cantidad positiva.
- **Administrada por admin**: el paso es opcional. Fundadores sin cantidad se rechazan.
- La lista opcional de miembros por direccion del formulario de inicializacion (`0xaddr:cantidad`) sigue funcionando. Si una direccion es fundadora y miembro, prevalece la cantidad del fundador.

## Que hace el despliegue

1. `CONFIGURE_ACCESS_PERMISSIONS` envia una sola transaccion de configuracion (`BootstrapCoordinator.multicall`) con los permisos, los fundadores, los miembros iniciales y las conexiones entre modulos. Fundadores y miembros no suman firmas. Dentro de ella, `bootstrapInitialization` hace un solo `MembershipToken.batchMint` para el deployer y todos los fundadores mientras el coordinador de bootstrap aun tiene `ADMIN_ROLE`, con un rol minter prestado temporalmente que se restaura en la misma llamada.
2. En una comunidad administrada por gobernanza, `FINALIZE_AUTHORITY_MODE` traspasa la autoridad al timelock despues, en una transaccion. Una comunidad administrada por admin ya queda cerrada en la transaccion de configuracion.
3. Los titulares se auto-delegan al recibir por primera vez (`MembershipTokenERC20Votes._update`), asi que `getVotes` muestra poder de inmediato y no hace falta una transaccion `delegate`.
4. La verificacion agrega el chequeo `FOUNDER_VOTING_POWER` para comunidades administradas por gobernanza: `totalSupply()` del MembershipToken debe ser mayor que cero (falla cerrado si no se puede leer).

Gas: fundadores, miembros iniciales y verificadores comparten la transaccion de configuracion, que tiene un tope de 16.777.216 de gas. El wizard rechaza antes de empezar una lista que no entra: unos 59 miembros iniciales con un fundador. El resto se invita despues del despliegue.

## QA en Base Sepolia (staging)

1. Abre el wizard en `https://manager-staging.shiftdesoc.io`, elige administrada por gobernanza, agrega dos wallets fundadoras y una cantidad, y despliega.
2. On chain: `totalSupply` es (wallets + 1) x cantidad, el deployer tiene la cantidad y `getVotes` muestra poder.
3. Crea una propuesta desde el Manager y vota con el deployer.
4. Prueba cantidad 0 o sin fundadores: el wizard lo bloquea con un mensaje.

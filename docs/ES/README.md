# Centro de Documentación Shift DeSoc

**Bienvenido a la documentación de Shift DeSoc.** Este centro proporciona documentación técnica y empresarial completa de Shift como infraestructura de DAO que cada comunidad puede operar por su cuenta.

El producto canónico es el sistema de contratos. La administración web y el indexador son herramientas de referencia que facilitan las operaciones, pero las comunidades pueden desplegar los contratos y construir o alojar sus propias herramientas sin depender de servicios operados por Shift.

## 🎯 Navegación Rápida

| Documento | Propósito |
|-----------|-----------|
| [**Whitepaper**](./Whitepaper.md) | Visión, modelo de negocio y caso de inversión |
| [**Arquitectura**](./Architecture.md) | Diseño del sistema y relaciones entre los contratos |
| [**Capas**](./Layers.md) | Referencia unificada de arquitectura de 5 capas |
| [**Tokenomics**](./Tokenomics.md) | Economía de tokens, distribución de ingresos y cohortes |
| [**Contratos**](./contracts/) | Documentación individual de contratos (páginas por contrato) |
| [**Guías**](./guides/) | Guías operativas para gestión de comunidades |

---

## 📚 Estructura de Documentación

### Documentos Principales

| Documento | Descripción |
|-----------|-------------|
| [Whitepaper.md](./Whitepaper.md) | Visión ejecutiva, modelo de negocio, oportunidad de mercado, caso de inversión |
| [Architecture.md](./Architecture.md) | Diseño del sistema, arquitectura de 5 capas, relaciones entre componentes, modelo de seguridad |
| [Layers.md](./Layers.md) | Referencia unificada de capas: coordinación, gobernanza, verificación, económica, comercio |
| [Tokenomics.md](./Tokenomics.md) | MembershipToken, monedas de la tienda, ValuableActionSBT (5 tipos), orden de los ingresos, cohortes de inversión |

### Add-ons (fuera del Core)

| Documento | Descripción |
|-----------|-------------|
| [addons/CommunityToken.md](./addons/CommunityToken.md) | Token de la comunidad: un ERC20 que se emite cuando se aprueba una acción valiosa, sin respaldo ni tope |
| [addons/Ration.md](./addons/Ration.md) | Créditos de ración: un módulo a medida que una comunidad puede construir sobre la tienda |

### Documentación de Contratos (páginas por contrato)

#### Capa 1: Coordinación Comunitaria
- [CommunityRegistry.md](./contracts/CommunityRegistry.md) — Metadatos de comunidad y coordinación de módulos
- [RequestHub.md](./contracts/RequestHub.md) — Foro de discusión y coordinación de ideas
- [DraftsManager.md](./contracts/DraftsManager.md) — Desarrollo colaborativo de propuestas
- [ParamController.md](./contracts/ParamController.md) — Gestión dinámica de parámetros
- [SBTPermissions.md](./contracts/SBTPermissions.md) — Qué posición o credencial puede llamar a una función

#### Capa 2: Gobernanza Democrática
- [ShiftGovernor.md](./contracts/ShiftGovernor.md) — Motor de gobernanza multi-opción
- [MembershipTokenERC20Votes.md](./contracts/MembershipTokenERC20Votes.md) — Tokens de gobernanza basados en mérito
- TimelockController (OpenZeppelin) — Retrasos de ejecución y protección

#### Capa 3: Verificación de Trabajo
- [ValuableActionRegistry.md](./contracts/ValuableActionRegistry.md) — Tipos de compromisos definidos por la comunidad
- [Engagements.md](./contracts/Engagements.md) — Flujo de verificación de compromisos de trabajo
- [VerifierPowerToken1155.md](./contracts/VerifierPowerToken1155.md) — Selección democrática de verificadores
- [VerifierElection.md](./contracts/VerifierElection.md) — Gobernanza y elecciones de verificadores
- [VerifierManager.md](./contracts/VerifierManager.md) — Candidatos y sorteo de cada jurado M-de-N
- [JuryRandomness.md](./contracts/JuryRandomness.md) — Número aleatorio de cada jurado, de Chainlink VRF
- [ValuableActionSBT.md](./contracts/ValuableActionSBT.md) — Tokens Soulbound multi-tipo (5 tipos)
- [CredentialManager.md](./contracts/CredentialManager.md) — Emisión de certificaciones
- [PositionManager.md](./contracts/PositionManager.md) — Ciclo de vida de posiciones
- [InvestmentCohortManager.md](./contracts/InvestmentCohortManager.md) — Rondas de inversión: escrow, hitos y jurado
- [InvestorApproval.md](./contracts/InvestorApproval.md) — Consentimiento de los inversores para reemplazar los contratos que les pagan

#### Capa 4: Motor Económico
- [CohortRegistry.md](./contracts/CohortRegistry.md) — Almacenamiento y seguimiento de cohortes de inversión
- [RevenueRouter.md](./contracts/RevenueRouter.md) — Contabilidad de ingresos basada en reclamos (primero las cohortes de inversión, luego posiciones y tesorería)
- [TreasuryAdapter.md](./contracts/TreasuryAdapter.md) — Política estática de gasto y constructor de payloads listos para Safe para la tesorería Safe
- [PositionSanctions.md](./contracts/PositionSanctions.md) — Suspende los ingresos de una posición

#### Capa 5: Módulos Comunitarios
- [StoreCatalog.md](./contracts/StoreCatalog.md) — Lo que vende la tienda: ofertas, precios y stock
- [Marketplace.md](./contracts/Marketplace.md) — Órdenes y custodia de la tienda (sin vendedores externos ni comisiones)
- [CommerceDisputes.md](./contracts/CommerceDisputes.md) — Reclamos y gancho opcional de árbitro externo ERC-792
- [HousingManager.md](./contracts/HousingManager.md) — Coordinación de co-vivienda
- [WorkOffers.md](./contracts/WorkOffers.md) — Trabajo puntual pagado desde una custodia

### Guías

| Guía | Propósito |
|------|-----------|
| [Desplegar en otra red](./guides/Deploy-On-Another-Network.md) | Llevar un despliegue nuevo a otra red EVM |
| [CLI de Administración](../EN/guides/COMMUNITY_ADMIN_CLI.md) | Operaciones por CLI para administradores de comunidad (en inglés) |
| [Herramientas de Gestión](../EN/guides/MANAGEMENT_TOOLS.md) | Scripts y utilidades de gestión del sistema (en inglés) |
| [Gestión de Cohortes](./guides/COHORT_MANAGEMENT.md) | Operaciones de cohortes de inversión |

---

## 🗺️ Documentación por Caso de Uso

### Entendiendo el Sistema
1. **Inicio**: [Architecture.md](./Architecture.md) — Visión general del sistema
2. **Profundización**: [Layers.md](./Layers.md) — Referencia capa por capa
3. **Economía**: [Tokenomics.md](./Tokenomics.md) — Mecánicas de tokens e ingresos
4. **Negocio**: [Whitepaper.md](./Whitepaper.md) — Visión y caso de inversión

### Fuente de Verdad
- El estado on-chain y los registros de eventos son canónicos.
- Los indexadores y las interfaces de administración son capas de conveniencia para consultar y operar ese estado.
- Las comunidades pueden alojar sus propios indexadores, frontends o flujos de CLI sin cambiar el modelo del protocolo.

### Implementando Gobernanza
1. [ShiftGovernor.md](./contracts/ShiftGovernor.md) — Motor de gobernanza principal
2. [MembershipTokenERC20Votes.md](./contracts/MembershipTokenERC20Votes.md) — Tokens de gobernanza

### Construyendo Verificación de Trabajo
1. [ValuableActionRegistry.md](./contracts/ValuableActionRegistry.md) — Definiciones de tipos de trabajo
2. [Engagements.md](./contracts/Engagements.md) — Flujo de verificación de compromisos
3. [VerifierManager.md](./contracts/VerifierManager.md) — Selección de jurados
4. [JuryRandomness.md](./contracts/JuryRandomness.md) — Cómo se sortea y se paga un jurado
5. [ValuableActionSBT.md](./contracts/ValuableActionSBT.md) — Emisión de SBT (5 tipos)
6. [WorkOffers.md](./contracts/WorkOffers.md) — Pago de trabajo puntual

### Gestionando Certificaciones y Posiciones
1. [CredentialManager.md](./contracts/CredentialManager.md) — Flujo de certificaciones
2. [PositionManager.md](./contracts/PositionManager.md) — Ciclo de vida de posiciones
3. [InvestmentCohortManager.md](./contracts/InvestmentCohortManager.md) — Coordinación de inversiones

### Configurando Distribución de Ingresos
1. [Tokenomics.md](./Tokenomics.md) — Explicación del orden de los ingresos
2. [RevenueRouter.md](./contracts/RevenueRouter.md) — Implementación de distribución
3. [CohortRegistry.md](./contracts/CohortRegistry.md) — Seguimiento de cohortes

---

## 📊 Estado Actual (Diciembre 2026)

**🚧 Beta Temprana (Base Sepolia Testnet)**
- Suite de contratos desplegada en Base Sepolia (testnet) para staging
- Sistema de despliegue vía API (~$0.19 por comunidad en testnet)
- Documentación EN/ES (Arquitectura, Capas, Tokenomics, páginas por contrato)
- Preparación para mainnet: en progreso; sin despliegue en mainnet aún

### Suite de Contratos (34 contratos)

| Capa | Contratos |
|------|-----------|
| **Infraestructura core** | CommunityRegistry, ParamController, BootstrapCoordinator, ShiftAccessManager, SBTPermissions |
| **Gobernanza** | ShiftGovernor (multi-opción nativa), MembershipTokenERC20Votes, TimelockController |
| **Verificación y reputación** | ValuableActionRegistry, Engagements, VerifierPowerToken1155, VerifierElection, VerifierManager, JuryRandomness, ValuableActionSBT, CredentialManager, MembershipInvites, PositionManager |
| **Económica** | PositionSanctions, CohortRegistry, InvestmentCohortManager, InvestorApproval, RevenueRouter, TreasuryAdapter, TreasuryPolicyGuard, SafeHandoffHelper |
| **Comercio y coordinación** | RequestHub, DraftsManager, StoreCatalog, Marketplace, CommerceDisputes, HousingManager, ProjectFactory, WorkOffers |

### Tipos de SBT (vía ValuableActionSBT)

| Tipo | Emitido Por | Propósito |
|------|-------------|-----------|
| WORK | Engagements | Compromisos de trabajo completados |
| ROLE | PositionManager | Posiciones completadas exitosamente |
| CREDENTIAL | CredentialManager | Certificaciones y formación |
| POSITION | PositionManager | Roles activos en curso |
| INVESTMENT | InvestmentCohortManager | Participación en inversiones |

---

## 🔐 Características de Seguridad

- **Ejecución con Timelock** previene ataques de gobernanza inmediatos
- **Elecciones democráticas de verificadores** aseguran responsabilidad comunitaria
- **Verificación M-de-N** para validación de trabajo
- **Mecanismos de apelación** para decisiones disputadas
- **Safe de tesorería + TreasuryPolicyGuard** (tokens, destinos y llamadas permitidos; límites de gasto opcionales, desactivados por defecto; ver [Safe-Treasury](./guides/Safe-Treasury.md))

## 📈 Pruebas y Cobertura

Todos los contratos mantienen ≥86% de cobertura de pruebas:
- **Pruebas unitarias** para funcionalidad individual de contratos
- **Pruebas de integración** para interacciones entre contratos
- **Pruebas fuzz** para validación de entrada
- **Umbral de cobertura** aplicado en CI/CD

---

_Para flujo de trabajo de desarrollo, ver [.github/copilot-instructions.md](../../.github/copilot-instructions.md)._

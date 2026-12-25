import { getClientLocale, type AppLocale } from "./i18n";

/**
 * UI chrome strings for the community overview, wallet menu, deploy helpers and
 * proposal detail. Chain names are never hardcoded here: callers pass the name
 * resolved from the chain registry.
 */
const chrome = {
  es: {
    overview: {
      community: "Comunidad",
      idLabel: "ID",
      indexer: "Indexador",
      lastChecked: "Última verificación",
      health: {
        synced: "sincronizado",
        lagging: "con retraso",
        error: "error",
        unknown: "desconocido"
      },
      comingSoonSuffix: " (Próximamente)",
      valuableActions: "Acciones de valor",
      verifiers: "Verificadores",
      elections: "Elecciones",
      credentials: "Credenciales",
      positions: "Posiciones",
      viewParameters: "Ver parámetros",
      editParameters: "Editar parámetros",
      technicalDetailTitle: "Detalle técnico",
      technicalDetailBlurb: "Módulos desplegados, parámetros on-chain y verificación de roles de esta comunidad.",
      sectionTabsAria: "Secciones de la comunidad",
      sectionTabsComingSoon: " · Próximamente"
    },
    coordination: {
      community: "Comunidad",
      communityNumber: (id: number) => `Comunidad #${id}`,
      indexer: "Indexador",
      health: {
        synced: "sincronizado",
        lagging: "con retraso",
        error: "error",
        unknown: "desconocido"
      },
      backToOverview: "Volver al resumen"
    },
    communityList: {
      fallbackName: (id: string | number) => `Comunidad ${id}`
    },
    activity: {
      previewsTitle: "Actividad reciente",
      requests: "Solicitudes",
      drafts: "Borradores",
      proposals: "Propuestas",
      viewAll: "Ver todo",
      createNew: "Crear nuevo",
      comingSoon: " (Próximamente)",
      loading: "Cargando vista previa…",
      empty: "Sin actividad reciente.",
      error: "Indexador no disponible. Reintentá para actualizar las vistas previas.",
      lagging: "Indexador con retraso: las vistas previas pueden estar desactualizadas."
    },
    state: {
      notFoundTitle: "Comunidad no encontrada",
      partialTitle: "Datos parciales no disponibles",
      notFoundDescription: "No se pudo resolver esta comunidad desde las fuentes on-chain.",
      partialDescription:
        "Algunas lecturas on-chain fallaron. Las secciones disponibles se muestran igual, con marcas de no disponible.",
      retry: "Reintentar"
    },
    modules: {
      title: "Resumen de módulos",
      present: "presente",
      missing: "faltante"
    },
    parameters: {
      title: "Resumen de parámetros",
      lastChecked: "última verificación"
    },
    access: {
      title: "Verificación de roles y accesos",
      wiring: "Cableado de accesos",
      checking: "verificando",
      signal: {
        pass: "verificado",
        fail: "no coincide",
        unavailable: "no disponible"
      },
      authorityMode: "Modo de autoridad",
      mode: {
        admin_managed: "Administrado por admin",
        governance_managed: "Administrado por gobernanza",
        unavailable: "no disponible"
      },
      timelockAdmin: "El timelock tiene el rol ADMIN",
      holder: {
        holds_admin: "tiene ADMIN",
        no_admin: "no tiene ADMIN",
        unavailable: "no disponible",
        not_checked: "sin verificar"
      },
      bindingsVerified: (ok: number, total: number) =>
        `${ok}/${total} vínculos selector-rol verificados on-chain (mismas reglas que verify-access-wiring).`,
      rowDetail: (expected: string, actual: string) => `(rol esperado ${expected}, actual ${actual})`
    },
    handoff: {
      title: "Verificación del traspaso a gobernanza",
      handoff: "Traspaso",
      checking: "verificando",
      status: {
        complete: "Traspaso completo",
        failed: "Autoridad anterior de admin persistente",
        not_performed: "Traspaso no realizado",
        unknown: "desconocido"
      },
      checkState: {
        pass: "correcto",
        fail: "falló",
        unknown: "desconocido"
      },
      positive: "Positiva",
      negative: "Negativa",
      note: "Mismas sondas de titular ADMIN que scripts/verify-handoff-admin-role.ts. Una sonda que no se puede leer se muestra como desconocida, nunca como correcta."
    },
    wallet: {
      connecting: "Conectando...",
      connect: "Conectar billetera",
      switchTo: (chainName: string) => `Cambiar a ${chainName}`,
      switchFailed: "No se pudo cambiar",
      connectedAria: "Billetera conectada",
      connected: "Conectada",
      copyAddress: "Copiar dirección",
      copy: "Copiar",
      copied: "Copiado",
      network: "Red",
      disconnect: "Desconectar",
      browserWalletTitle: "Billetera del navegador / extensión",
      walletTitle: "Billetera"
    },
    deployPreflight: {
      runPrompt: "Ejecutá la verificación previa para validar los requisitos.",
      title: "Verificación previa",
      wallet: "Billetera",
      connected: "conectada",
      disconnected: "desconectada",
      network: "Red",
      supported: "soportada",
      unsupported: "no soportada",
      sharedInfra: "Infraestructura compartida",
      sharedReady: "lista",
      sharedMissing: "faltante / inválida",
      sharedSkipped: "omitida (cambiá de red)",
      funds: "Fondos",
      sufficient: "suficientes",
      insufficient: "insuficientes",
      required: "Requerido",
      current: "Actual",
      sharedDetails: "Detalle de infraestructura compartida",
      notResolved: "sin resolver",
      probeOk: "sonda correcta",
      probeFailed: "sonda fallida",
      allPassed: "Se cumplieron todos los requisitos de despliegue.",
      outdatedFactories: (names: string) =>
        `Estos contratos de despliegue son de una versión anterior y el despliegue se detendría a la mitad: ${names}. Quien administra este Manager debe desplegar los nuevos (deploy-shared-infra) y actualizar sus direcciones.`
    },
    deployForm: {
      title: "Configuración del despliegue",
      intro:
        "Configurá la comunidad antes de iniciar el despliegue. El despliegue se habilita solo cuando los campos obligatorios son válidos.",
      communityName: "Nombre de la comunidad",
      communityNamePlaceholder: "Shift Builders Collective",
      treasuryVault: "Dirección de la bóveda del tesoro",
      communityDescription: "Descripción de la comunidad",
      communityDescriptionPlaceholder: "Propósito breve y modelo operativo de esta comunidad",
      metadataUri: "URI de metadatos de la comunidad (opcional)",
      stableToken: "Dirección del token estable del tesoro",
      supportedTokens: "Tokens soportados (separados por coma)",
      initialSetup: "Configuración inicial de la comunidad (opcional)",
      initialSetupHint:
        "Se aplica en una transacción adicional mientras el coordinador de arranque todavía es admin. Dejalo vacío para empezar con una comunidad vacía pero válida.",
      initialMembers: "Miembros iniciales (0xdirección[:tokens], separados por coma)",
      initialVerifiers: "Verificadores iniciales (separados por coma)",
      starterAction: "Activar una acción de valor inicial (contribución a la comunidad, 10 tokens de membresía)",
      deployerWallet: "Billetera de despliegue",
      notConnected: "No conectada",
      looksValid: "La configuración parece válida."
    },
    deployConfigSteps: {
      switchWalletTo: (chainName: string) => `Cambiar la wallet a ${chainName}`,
      switchNetworkFailed: "No se pudo cambiar de red. Cambiala desde tu wallet.",
      designModeHint:
        "¿Sin saldo para gas? Activá el modo diseño para ver el flujo completo sin ejecutar transacciones.",
      designModeOff: "Desactivar modo diseño",
      designModeOn: "Continuar en modo diseño"
    },
    proposalDetail: {
      colTarget: "Destino",
      colValue: "Valor",
      colFunction: "Función",
      colCalldata: "Calldata",
      colVoter: "Votante",
      colWeight: "Peso",
      colOption: "Opción",
      colCast: "Emitido",
      notAvailable: "N/D",
      optionAgainst: "En contra",
      optionFor: "A favor",
      optionAbstain: "Abstención",
      optionN: (index: number) => `Opción ${index}`,
      allocationLabel: (option: string) => `Asignación ${option}`,
      transactionFailed: "La transacción falló"
    },
    directProposal: {
      titlePlaceholder: "Reducir la latencia del período de revisión",
      summaryPlaceholder: "Fijar los períodos de revisión al mínimo para acelerar los flujos de moderación.",
      descriptionPlaceholder: "Describí la justificación, el alcance, los riesgos y los resultados esperados."
    }
  },
  en: {
    overview: {
      community: "Community",
      idLabel: "ID",
      indexer: "Indexer",
      lastChecked: "Last checked",
      health: {
        synced: "synced",
        lagging: "lagging",
        error: "error",
        unknown: "unknown"
      },
      comingSoonSuffix: " (Coming soon)",
      valuableActions: "Valuable actions",
      verifiers: "Verifiers",
      elections: "Elections",
      credentials: "Credentials",
      positions: "Positions",
      viewParameters: "View parameters",
      editParameters: "Edit parameters",
      technicalDetailTitle: "Technical detail",
      technicalDetailBlurb: "Deployed modules, on-chain parameters and role verification for this community.",
      sectionTabsAria: "Community sections",
      sectionTabsComingSoon: " · Coming soon"
    },
    coordination: {
      community: "Community",
      communityNumber: (id: number) => `Community #${id}`,
      indexer: "Indexer",
      health: {
        synced: "synced",
        lagging: "lagging",
        error: "error",
        unknown: "unknown"
      },
      backToOverview: "Back to Overview"
    },
    communityList: {
      fallbackName: (id: string | number) => `Community ${id}`
    },
    activity: {
      previewsTitle: "Recent activity previews",
      requests: "Requests",
      drafts: "Drafts",
      proposals: "Proposals",
      viewAll: "View all",
      createNew: "Create new",
      comingSoon: " (Coming soon)",
      loading: "Loading preview…",
      empty: "No recent activity.",
      error: "Indexer unavailable. Retry to refresh previews.",
      lagging: "Indexer lagging: previews may be stale."
    },
    state: {
      notFoundTitle: "Community not found",
      partialTitle: "Partial data unavailable",
      notFoundDescription: "This community could not be resolved from on-chain sources.",
      partialDescription: "Some on-chain reads failed. Available sections are still shown with unavailable markers.",
      retry: "Retry"
    },
    modules: {
      title: "Modules summary",
      present: "present",
      missing: "missing"
    },
    parameters: {
      title: "Parameters summary",
      lastChecked: "last checked"
    },
    access: {
      title: "Role & access verification",
      wiring: "Access wiring",
      checking: "checking",
      signal: {
        pass: "verified",
        fail: "mismatch",
        unavailable: "unavailable"
      },
      authorityMode: "Authority mode",
      mode: {
        admin_managed: "Admin-managed",
        governance_managed: "Governance-managed",
        unavailable: "unavailable"
      },
      timelockAdmin: "Timelock holds ADMIN role",
      holder: {
        holds_admin: "holds ADMIN",
        no_admin: "does not hold ADMIN",
        unavailable: "unavailable",
        not_checked: "not checked"
      },
      bindingsVerified: (ok: number, total: number) =>
        `${ok}/${total} selector-role bindings verified on-chain (same rules as verify-access-wiring).`,
      rowDetail: (expected: string, actual: string) => `(expected role ${expected}, actual ${actual})`
    },
    handoff: {
      title: "Governance handoff verification",
      handoff: "Handoff",
      checking: "checking",
      status: {
        complete: "Handoff complete",
        failed: "Former admin authority lingering",
        not_performed: "Handoff not performed",
        unknown: "unknown"
      },
      checkState: {
        pass: "pass",
        fail: "fail",
        unknown: "unknown"
      },
      positive: "Positive",
      negative: "Negative",
      note: "Same ADMIN-holder probes as scripts/verify-handoff-admin-role.ts. A probe that cannot be read is shown as unknown, never as pass."
    },
    wallet: {
      connecting: "Connecting...",
      connect: "Connect Wallet",
      switchTo: (chainName: string) => `Switch to ${chainName}`,
      switchFailed: "Failed to switch",
      connectedAria: "Wallet connected",
      connected: "Connected",
      copyAddress: "Copy address",
      copy: "Copy",
      copied: "Copied",
      network: "Network",
      disconnect: "Disconnect",
      browserWalletTitle: "Browser Wallet / Extension",
      walletTitle: "Wallet"
    },
    deployPreflight: {
      runPrompt: "Run preflight to validate requirements.",
      title: "Preflight",
      wallet: "Wallet",
      connected: "connected",
      disconnected: "disconnected",
      network: "Network",
      supported: "supported",
      unsupported: "unsupported",
      sharedInfra: "Shared infra",
      sharedReady: "ready",
      sharedMissing: "missing / invalid",
      sharedSkipped: "skipped (switch network)",
      funds: "Funds",
      sufficient: "sufficient",
      insufficient: "insufficient",
      required: "Required",
      current: "Current",
      sharedDetails: "Shared infra details",
      notResolved: "not resolved",
      probeOk: "probe ok",
      probeFailed: "probe failed",
      allPassed: "All deployment prerequisites passed.",
      outdatedFactories: (names: string) =>
        `These deployment contracts are from an older version and the deployment would stop halfway: ${names}. Whoever runs this Manager must deploy the new ones (deploy-shared-infra) and update their addresses.`
    },
    deployForm: {
      title: "Deployment Configuration",
      intro:
        "Configure the community before starting deployment. Start deploy is enabled only after required fields are valid.",
      communityName: "Community name",
      communityNamePlaceholder: "Shift Builders Collective",
      treasuryVault: "Treasury vault address",
      communityDescription: "Community description",
      communityDescriptionPlaceholder: "Short purpose and operating model for this community",
      metadataUri: "Community metadata URI (optional)",
      stableToken: "Treasury stable token address",
      supportedTokens: "Supported tokens (comma separated)",
      initialSetup: "Initial community setup (optional)",
      initialSetupHint:
        "Applied in one extra transaction while the bootstrap coordinator still has admin. Leave empty to start with an empty but valid community.",
      initialMembers: "Initial members (0xaddress[:tokens], comma separated)",
      initialVerifiers: "Initial verifiers (comma separated)",
      starterAction: "Activate a starter valuable action (community contribution, 10 membership tokens)",
      deployerWallet: "Deployer wallet",
      notConnected: "Not connected",
      looksValid: "Configuration looks valid."
    },
    deployConfigSteps: {
      switchWalletTo: (chainName: string) => `Switch wallet to ${chainName}`,
      switchNetworkFailed: "Could not switch network. Switch it from your wallet.",
      designModeHint: "No gas balance? Turn on design mode to see the full flow without sending transactions.",
      designModeOff: "Turn off design mode",
      designModeOn: "Continue in design mode"
    },
    proposalDetail: {
      colTarget: "Target",
      colValue: "Value",
      colFunction: "Function",
      colCalldata: "Calldata",
      colVoter: "Voter",
      colWeight: "Weight",
      colOption: "Option",
      colCast: "Cast",
      notAvailable: "N/A",
      optionAgainst: "Against",
      optionFor: "For",
      optionAbstain: "Abstain",
      optionN: (index: number) => `Option ${index}`,
      allocationLabel: (option: string) => `Allocation ${option}`,
      transactionFailed: "Transaction failed"
    },
    directProposal: {
      titlePlaceholder: "Reduce review period latency",
      summaryPlaceholder: "Set review periods to minimum to accelerate moderation workflows.",
      descriptionPlaceholder: "Describe rationale, scope, risks, and expected outcomes."
    }
  }
} as const;

export function getChromeI18n(locale: AppLocale = getClientLocale()) {
  return chrome[locale];
}

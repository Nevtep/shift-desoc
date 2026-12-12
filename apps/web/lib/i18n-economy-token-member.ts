import { getClientLocale, type AppLocale } from "./i18n";

const member = {
  es: {
    title: "Mi token de la comunidad",
    balance: "Tu balance",
    backingAsset: "Activo de respaldo",
    allowance: "Aprobado",
    unbackedNote: "Este token no tiene respaldo: no se puede acuñar ni canjear por tu cuenta.",
    pausedNote: "El token está pausado.",
    mintTitle: "Acuñar (1:1 con el activo de respaldo)",
    redeemTitle: "Canjear",
    amount: "Monto",
    previewMint: "Recibirás",
    previewRedeem: "Bruto / comisión / neto",
    feeLabel: "Comisión de canje",
    approve: "Aprobar",
    mint: "Acuñar",
    redeem: "Canjear",
    exceedsMax: "Supera el suministro máximo.",
    insufficient: "Balance insuficiente.",
    invalid: "Ingresá un monto válido.",
    walletDisconnected: "Conectá tu wallet.",
    submitted: "Transacción enviada",
    failed: "La transacción falló",
  },
  en: {
    title: "My community token",
    balance: "Your balance",
    backingAsset: "Backing asset",
    allowance: "Approved",
    unbackedNote: "This token is unbacked: you cannot mint or redeem it yourself.",
    pausedNote: "The token is paused.",
    mintTitle: "Mint (1:1 with the backing asset)",
    redeemTitle: "Redeem",
    amount: "Amount",
    previewMint: "You will receive",
    previewRedeem: "Gross / fee / net",
    feeLabel: "Redemption fee",
    approve: "Approve",
    mint: "Mint",
    redeem: "Redeem",
    exceedsMax: "Exceeds max supply.",
    insufficient: "Insufficient balance.",
    invalid: "Enter a valid amount.",
    walletDisconnected: "Connect your wallet.",
    submitted: "Transaction submitted",
    failed: "Transaction failed",
  },
} as const;

export function getTokenMemberI18n(locale: AppLocale = getClientLocale()) {
  return member[locale];
}

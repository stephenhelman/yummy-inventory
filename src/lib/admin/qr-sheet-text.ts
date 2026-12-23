import en from "../../../messages/en.json";
import es from "../../../messages/es.json";

// The printed staff-setup sheet is always in BOTH languages, whatever language the Owner reads the app in.
// getTranslations({ locale }) does not do this here (the request only loads the signed-in user's messages),
// so the sheet's own few lines are read straight from the two message files. Plain text, no variables.
export const QR_SHEET_TEXT = { en: en.qrSheet, es: es.qrSheet } as const;

import Link from "next/link";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { requireUser } from "@/lib/auth/guard";
import { installUrl, isProductionDeploy, originFromHeaders, qrSvg } from "@/lib/admin/qr";
import { QR_SHEET_TEXT } from "@/lib/admin/qr-sheet-text";
import { PrintButton } from "@/components/admin/PrintButton";
import review from "@/components/admin/review.module.css";
import styles from "@/components/admin/settings.module.css";

export async function generateMetadata() {
  const t = await getTranslations("settings");
  return { title: t("qr.title") };
}

// ONE code, pointing at /install: an installed app cannot be opened from a QR code, so a code per location
// would only open a browser tab. The printed sheet is in both languages whatever language the Owner reads.
export default async function QrSheetPage() {
  await requireUser("OWNER");
  const t = await getTranslations("settings");
  const { en, es } = QR_SHEET_TEXT;
  const h = await headers();
  const origin = originFromHeaders((name) => h.get(name));
  const url = origin ? installUrl(origin) : null;
  const live = isProductionDeploy();

  return (
    <div className={review.screen}>
      <header className={`${review.top} ${styles.noPrint}`}>
        <Link href="/settings" className={review.close}>
          {t("back")}
        </Link>
        <h1 className={review.title}>{t("qr.title")}</h1>
      </header>
      <p className={`${styles.meta} ${styles.noPrint}`}>{t("qr.intro")}</p>

      {!url ? (
        <p className={styles.warnBox} role="alert">
          {t("qr.noOrigin")}
        </p>
      ) : (
        <>
          {/* Not hidden when printing: a sheet printed from a test address must say so on the paper. */}
          {!live && (
            <p className={styles.warnBox} role="alert">
              {t("qr.previewWarn", { address: url })}
            </p>
          )}
          <section className={styles.sheet}>
            <h2 className={styles.sheetTitle}>{en.title}</h2>
            <p className={styles.sheetTitleEs}>{es.title}</p>
            <div className={styles.qr} role="img" aria-label={url} dangerouslySetInnerHTML={{ __html: qrSvg(url) }} />
            <p className={styles.sheetUrl}>{url}</p>
            <div className={styles.steps}>
              <div>
                <h2>{en.scan}</h2>
                <ol>
                  <li>{en.step1}</li>
                  <li>{en.step2}</li>
                  <li>{en.step3}</li>
                </ol>
              </div>
              <div>
                <h2>{es.scan}</h2>
                <ol>
                  <li>{es.step1}</li>
                  <li>{es.step2}</li>
                  <li>{es.step3}</li>
                </ol>
              </div>
            </div>
          </section>
          {live && (
            <div className={styles.noPrint}>
              <PrintButton label={t("qr.print")} />
            </div>
          )}
        </>
      )}
    </div>
  );
}

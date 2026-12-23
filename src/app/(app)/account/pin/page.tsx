import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { requireUser } from "@/lib/auth/guard";
import { pinLengthFor } from "@/lib/auth/pin-rules";
import { ChangePinForm } from "@/components/admin/ChangePinForm";
import styles from "@/components/admin/users.module.css";
import products from "@/components/admin/products.module.css";

export async function generateMetadata() {
  const t = await getTranslations("admin");
  return { title: t("pin.title") };
}

// Everyone signed in, STAFF included, may change their own PIN.
export default async function ChangePinPage() {
  const user = await requireUser();
  const t = await getTranslations("admin");
  return (
    <div className={styles.pinPage}>
      <header className={products.head}>
        <h1 className={products.title}>{t("pin.title")}</h1>
        <Link href="/" className={products.back}>
          {t("pin.back")}
        </Link>
      </header>
      <p className={styles.meta}>{t("pin.intro", { digits: pinLengthFor(user.role) })}</p>
      <ChangePinForm role={user.role} />
    </div>
  );
}

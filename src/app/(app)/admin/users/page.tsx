import Link from "next/link";
import { getTranslations, getLocale } from "next-intl/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/guard";
import { canManage } from "@/lib/auth/roles";
import { loadUserList } from "@/lib/admin/users";
import products from "@/components/admin/products.module.css";
import styles from "@/components/admin/users.module.css";

export async function generateMetadata() {
  const t = await getTranslations("admin");
  return { title: t("users.metaTitle") };
}

export default async function UsersPage() {
  const viewer = await requireUser("MANAGER");
  const t = await getTranslations("admin");
  const locale = await getLocale();
  const items = await loadUserList(db, viewer.storeId);
  const store = await db.store.findFirst({ where: { id: viewer.storeId }, select: { timezone: true } });
  const when = (d: Date) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: store?.timezone }).format(d);

  return (
    <div className={products.page}>
      <header className={products.head}>
        <h1 className={products.title}>{t("users.title")}</h1>
        <Link href="/admin" className={products.back}>
          {t("products.toAdmin")}
        </Link>
      </header>
      <div className={products.list}>
        <div className={products.tools} style={{ gridTemplateColumns: "1fr" }}>
          <Link href="/admin/users/new" className={products.add}>
            {t("users.add")}
          </Link>
        </div>
        <ul className={products.rows} style={{ background: "#fff", border: "2px solid #ead9c8", borderRadius: "var(--radius)", overflow: "hidden" }}>
          {items.map((u, i) => {
            const mine = u.id === viewer.id;
            const open = mine || canManage(viewer.role, u.role);
            const body = (
              <>
                <span className={products.rowName}>
                  {u.name}
                  {mine && <span className={products.chipOff}>{t("users.you")}</span>}
                </span>
                <span className={products.rowMeta}>
                  {t(`users.roleOption.${u.role}.title`)}
                  {!u.active && <span className={products.chipOff}>{t("products.inactive")}</span>}
                  {u.locked && <span className={products.chipWarn}>{t("users.lockedChip", { minutes: u.lockedMinutes })}</span>}
                  {u.active && ` · ${t("users.phoneCount", { count: u.phones })}`}
                  {u.lastSignIn && ` · ${t("users.lastSignIn", { date: when(u.lastSignIn) })}`}
                </span>
                {!open && <span className={styles.ownerOnly}>{t("users.ownerOnly")}</span>}
              </>
            );
            return (
              <li key={u.id} className={`${products.row} ${u.active ? "" : products.rowOff}`} style={{ gridTemplateColumns: "1fr", ...(i === 0 ? { borderTop: 0 } : {}) }}>
                {open ? (
                  <Link href={`/admin/users/${u.id}`} className={products.rowMain}>
                    {body}
                  </Link>
                ) : (
                  <div className={products.rowMain}>{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

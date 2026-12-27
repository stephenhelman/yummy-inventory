import type { ReactNode } from "react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { requireUser } from "@/lib/auth/guard";
import { visibleNav } from "@/lib/auth/roles";
import { Nav } from "@/components/Nav";
import { LogoutButton } from "@/components/LogoutButton";
import { LanguageSwitch } from "@/components/LanguageSwitch";
import styles from "@/components/AppShell.module.css";

// Every page in this group requires a signed-in user. The role and active flag are re-read
// from the database on each request (see getAuth), so a deactivated user is out on the next load.
export default async function AppLayout({ children }: { children: ReactNode }) {
  const user = await requireUser();
  const t = await getTranslations();
  const items = visibleNav(user.role).map(({ href, labelKey }) => ({ href, labelKey }));
  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <div className={styles.who}>
          <span className={styles.name}>{user.name}</span>
          <span className={styles.role}>{t(`shell.roles.${user.role}`)}</span>
          <Link href="/account/pin" className={styles.pinLink}>
            {t("shell.changePin")}
          </Link>
        </div>
        <div className={styles.tools}>
          <LanguageSwitch />
          <LogoutButton userId={user.id} />
        </div>
      </header>
      <main className={styles.main}>{children}</main>
      <Nav items={items} />
    </div>
  );
}

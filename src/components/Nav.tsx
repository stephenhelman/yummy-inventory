"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import styles from "./AppShell.module.css";

export interface NavLink {
  href: string;
  labelKey: string;
}

export function Nav({ items }: { items: NavLink[] }) {
  const t = useTranslations("nav");
  const pathname = usePathname();
  // Review mode is full screen: its own bar replaces the bottom nav.
  if (pathname.startsWith("/admin/review")) return null;
  return (
    <nav className={styles.nav} aria-label={t("label")}>
      {items.map((item) => {
        const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
        return (
          <Link key={item.href} href={item.href} className={active ? styles.navActive : styles.navLink} aria-current={active ? "page" : undefined}>
            {t(item.labelKey)}
          </Link>
        );
      })}
    </nav>
  );
}

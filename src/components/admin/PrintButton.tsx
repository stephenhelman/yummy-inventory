"use client";

import styles from "./review.module.css";

export function PrintButton({ label }: { label: string }) {
  return (
    <button type="button" className={styles.primary} onClick={() => window.print()}>
      {label}
    </button>
  );
}

import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getOptionalUser } from "@/lib/auth/guard";
import { readDeviceId } from "@/lib/auth/device";
import { browserStaffLoginAllowed } from "@/lib/auth/env";
import { listLoginUsers } from "@/lib/auth/login";
import { LoginForm } from "./LoginForm";

export async function generateMetadata() {
  const t = await getTranslations("login");
  return { title: t("title") };
}

export default async function LoginPage() {
  if (await getOptionalUser()) redirect("/");

  // Sprint 3 passes the geofence result here so staff names are hidden off-site.
  const users = await listLoginUsers();
  const hasDevice = (await readDeviceId()) !== null;

  return <LoginForm users={users} hasDevice={hasDevice} allowBrowserStaff={browserStaffLoginAllowed()} />;
}

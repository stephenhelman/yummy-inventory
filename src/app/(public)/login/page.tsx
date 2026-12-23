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

  // Only Manager and Owner names are in the page. Staff names arrive from checkLocation() once the
  // phone's location has been verified inside the fence, so they never appear in the HTML.
  const leaders = await listLoginUsers({ includeStaff: false });
  const hasDevice = (await readDeviceId()) !== null;

  return <LoginForm leaders={leaders} hasDevice={hasDevice} allowBrowserStaff={browserStaffLoginAllowed()} />;
}

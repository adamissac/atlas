import type { Metadata } from "next";
import { cookies } from "next/headers";
import { config } from "@atlas/core";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  return { title: { default: config.productName, template: `%s · ${config.productName}` }, robots: { index: false, follow: false }, appleWebApp: { capable: true, title: config.productName } };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const theme = (await cookies()).get("atlas_theme")?.value ?? "dark";
  return (
    <html lang="en" className={theme === "light" ? "" : "dark"}>
      <body className="font-sans text-fg">{children}</body>
    </html>
  );
}

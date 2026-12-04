import type { Metadata, Viewport } from "next";
import { Barlow, Barlow_Condensed } from "next/font/google";
import "./globals.css";
import UpdateNotice from "@/components/UpdateNotice";
import OfflineStatus from "@/components/OfflineStatus";
import { I18nProvider } from "@/lib/i18n/client";
import { getT, locale } from "@/lib/i18n/server";

const head = Barlow_Condensed({ variable: "--font-head", weight: ["700", "800"], subsets: ["latin"] });
// body text in Barlow: the same family as the headings, so the app speaks with one voice
const body = Barlow({ variable: "--font-body", weight: ["400", "600"], subsets: ["latin"] });

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t.app.name, description: t.app.description, robots: { index: false, follow: false } };
}

export const viewport: Viewport = {
  themeColor: "#F5F8FA",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const lang = await locale();
  return (
    <html lang={lang} className={`${head.variable} ${body.variable}`}>
      <body>
        <I18nProvider locale={lang}>
          {children}
          <UpdateNotice />
          <OfflineStatus />
        </I18nProvider>
      </body>
    </html>
  );
}

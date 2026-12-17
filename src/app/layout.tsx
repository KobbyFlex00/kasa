import type { Metadata } from "next";
import { Geist } from "next/font/google";
import Link from "next/link";
import "./globals.css";

const geist = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });

const app = process.env.NEXT_PUBLIC_APP_NAME || "Kasa";
const org = process.env.NEXT_PUBLIC_ORG_NAME;

export const metadata: Metadata = {
  title: org ? `${app} · ${org}` : `${app} · Meetings to minutes`,
  description: "Record meetings and turn them into minutes.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geist.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col font-sans">
        <header className="no-print border-b border-gray-200 bg-white">
          <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
            <Link href="/" className="flex items-center gap-2 font-semibold text-ink">
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-brand text-white">●</span>
              <span>{app}<span className="font-normal text-gray-500">{org ? ` · ${org}` : " · Meetings to minutes"}</span></span>
            </Link>
            <Link href="/meetings/new" className="btn-primary">New meeting</Link>
          </div>
        </header>
        <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-6">{children}</main>
      </body>
    </html>
  );
}

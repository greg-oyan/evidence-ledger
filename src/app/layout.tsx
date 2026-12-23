import type { Metadata } from "next";
import { Inter } from "next/font/google";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  authors: [{ name: "Greg Oyan", url: "https://greg-oyan.github.io/" }],
  creator: "Greg Oyan",
  title: "Evidence Ledger",
  description:
    "Paste a document, receive an evidence ledger: every major claim extracted, classified, scored, and matched to verbatim supporting passages or a documented absence.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${inter.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}

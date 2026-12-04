import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import { ReactNode } from "react";
import "./globals.css";
import { Providers } from "@/components/shared/providers";
import { Toaster } from "@/components/ui/toaster";
import { ServiceWorkerRegister } from "@/components/shared/service-worker-register";

const inter = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
  variable: "--font-inter",
  display: "swap"
});

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL || "https://www.teamsafetag.me"),
  title: "SafeTag — Hardware-free QR cloakroom for everyone, anywhere",
  description:
    "SafeTag is a hardware-free, software-only secure belongings management platform — for everyone, anywhere. Leave your phone or bag at a staffed counter, get a QR token, and collect it back with the same token. No lockers, no hardware, no app needed.",
  keywords:
    "QR cloakroom, secure belongings storage, QR receipt, deposit counter, belongings management, hardware-free storage",
  applicationName: "SafeTag",
  robots: "index, follow",
  alternates: {
    canonical: "/"
  },
  openGraph: {
    title: "SafeTag — Hardware-free QR cloakroom for everyone, anywhere",
    description: "Leave your phone or bag at a staffed counter, get a QR token, and collect it back with the same token. No lockers, no hardware, no app needed.",
    url: "https://www.teamsafetag.me",
    siteName: "SafeTag",
    locale: "en_IN",
    type: "website"
  },
  twitter: {
    card: "summary_large_image",
    title: "SafeTag — Hardware-free QR cloakroom for everyone, anywhere",
    description: "Hardware-free secure deposit system for everyone, anywhere"
  },
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "SafeTag"
  },
  icons: {
    icon: "/icons/safetag-icon.svg",
    apple: "/icons/safetag-icon.svg",
    shortcut: "/icons/safetag-icon.svg"
  }
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#002858" },
    { media: "(prefers-color-scheme: dark)", color: "#0F172A" }
  ],
  width: "device-width",
  initialScale: 1
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${inter.variable} min-h-dvh font-sans`}>
        <Providers>
          <ServiceWorkerRegister />
          {children}
          <Toaster />
        </Providers>
      </body>
    </html>
  );
}

import type { Metadata, Viewport } from "next";
import "./globals.css";
import { inter, jetbrainsMono } from "./fonts";
import { ToastProvider } from "@/components/ui/toast";
import { PublikProvider } from "@/components/publik/publik-provider";

export const metadata: Metadata = {
  title: {
    default: "Inkcheck",
    template: "%s | Inkcheck",
  },
  description: "Inkcheck checks whether a text was written by a person or by an AI model, sentence by sentence. Invite only.",
  icons: { icon: "/icon.svg" },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: "#F6F5F1",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // PublikProvider stays only for its hooks; with hosted={false} it renders nothing of publik and loads nothing.
  return (
    <html lang="en" className={`${inter.variable} ${jetbrainsMono.variable}`}>
      <body className="min-h-screen bg-paper font-sans text-ink antialiased">
        <PublikProvider hosted={false} embedScript="">
          <ToastProvider>{children}</ToastProvider>
        </PublikProvider>
      </body>
    </html>
  );
}

import "./globals.css";
import Script from "next/script";

export const metadata = {
  title: "Krikbuzz Live · Match Centre",
  description: "Follow live cricket fixtures, ball-by-ball updates, match stories and fan predictions on Krikbuzz.",
  icons: {
    icon: "/icon.svg"
  },
  manifest: "/manifest.webmanifest"
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta name="theme-color" content="#080a10" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@fontsource-variable/mona-sans@5.3.0/wdth.css" />
        <link rel="stylesheet" href="/styles.css?v=61" />
      </head>
      <body suppressHydrationWarning>
        {children}
        <Script src="/cinematic-intro.js?v=13" type="module" strategy="afterInteractive" />
        <Script src="/app.js?v=26" strategy="afterInteractive" />
      </body>
    </html>
  );
}

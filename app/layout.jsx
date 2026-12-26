import "./globals.css";
import Script from "next/script";

export const metadata = {
  title: "Krikbuzz Live · Match Centre",
  description: "Follow live cricket fixtures, ball-by-ball updates, match stories and fan predictions on Krikbuzz.",
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }
    ],
    apple: "/icons/icon-192.png"
  },
  manifest: "/manifest.webmanifest"
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta name="theme-color" content="#080a10" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-title" content="Krikbuzz" />
        <link rel="preload" as="image" href="/videos/cinematic-poster.webp" fetchPriority="high" />
        <link rel="apple-touch-icon" href="/icons/icon-192.png" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@fontsource-variable/mona-sans@5.3.0/wdth.css" />
        <link rel="stylesheet" href="/styles.css?v=75" />
      </head>
      <body suppressHydrationWarning>
        {children}
        <Script src="/cinematic-intro.js?v=19" type="module" crossOrigin="anonymous" strategy="afterInteractive" />
        <Script src="/app.js?v=44" strategy="afterInteractive" />
      </body>
    </html>
  );
}

import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import './globals.css';
import '@/styles/m3-expressive.css';
import '@/styles/account-settings.css';
import { WatchlistProvider } from '@/context/WatchlistContext';
import { LanguageProvider } from '@/context/LanguageContext';
import { ProviderProvider } from '@/context/ProviderContext';
import { ProfileProvider } from '@/context/ProfileContext';

const outfit = localFont({
  src: '../../node_modules/@fontsource-variable/outfit/files/outfit-latin-wght-normal.woff2',
  variable: '--font-outfit',
  weight: '100 900',
  display: 'swap',
});

export const viewport: Viewport = {
  themeColor: '#00050d',
};

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000'),
  title: 'Tea+ - Stream Movies, TV Shows & Originals',
  description:
    'Experience the best in entertainment on Tea+. Stream blockbuster movies, award-winning series, and exclusive originals.',
  keywords: ['Tea+', 'Tea Plus', 'Streaming', 'Movies', 'TV Shows', 'Watch Online'],
  openGraph: {
    title: 'Tea+ - Stream Movies, TV Shows & Originals',
    description: 'Watch anywhere. Cancel anytime. Start your Tea+ experience.',
    type: 'website',
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={outfit.variable}>
      <body>
        <WatchlistProvider>
          <LanguageProvider>
            <ProfileProvider>
              <ProviderProvider>{children}</ProviderProvider>
            </ProfileProvider>
          </LanguageProvider>
        </WatchlistProvider>
      </body>
    </html>
  );
}

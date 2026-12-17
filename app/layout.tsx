import type { Metadata } from 'next';
import './globals.css';
import './freezer-diagram.css';
import './edit-session.css';
import './history.css';
import EditCodeSession from './EditCodeSession';
import HistoryPanel from './HistoryPanel';

export const metadata: Metadata = {
  metadataBase: new URL(process.env.SITE_URL ?? 'http://localhost:3000'),
  title: '−80°C Freezer Map',
  description: 'Mobile-first shared freezer space map for HKUST(GZ).',
  openGraph: {
    title: '−80°C Freezer Map',
    description: 'HKUST(GZ) Shared Storage · Find samples fast',
    images: [{ url: '/og.png', width: 1731, height: 909, alt: '−80°C Freezer Map' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: '−80°C Freezer Map',
    description: 'HKUST(GZ) Shared Storage · Find samples fast',
    images: ['/og.png'],
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="zh-CN"><body>{children}<div className="utility-bar" aria-label="冰箱管理工具"><HistoryPanel /><EditCodeSession /></div></body></html>;
}

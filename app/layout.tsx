import type { Metadata, Viewport } from 'next'
import '@fontsource-variable/inter'
import './globals.css'
import { Suspense } from 'react'
import Motion from '@/components/Motion'

export const metadata: Metadata = { title: 'Sales EOD Tracker' }
export const viewport: Viewport = { width: 'device-width', initialScale: 1 }

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <Suspense>
          <Motion />
        </Suspense>
      </body>
    </html>
  )
}

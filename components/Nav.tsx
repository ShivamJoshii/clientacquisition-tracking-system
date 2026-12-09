import Link from 'next/link'
import type { Rep } from '@/lib/auth'

export default function Nav({ rep, active }: { rep: Rep; active?: string }) {
  const links =
    rep.role === 'manager'
      ? [
          { href: '/dashboard', label: 'Dashboard' },
          { href: '/admin', label: 'Admin' },
        ]
      : []
  return (
    <header className="nav">
      <strong>Sales EOD</strong>
      <nav>
        {links.map((l) => (
          <Link key={l.href} href={l.href} className={active === l.href ? 'on' : ''}>
            {l.label}
          </Link>
        ))}
      </nav>
      <form action="/auth/signout" method="post" className="who">
        <span>{rep.name}</span>
        <Link href="/account/password">Password</Link>
        <button className="link">Sign out</button>
      </form>
    </header>
  )
}

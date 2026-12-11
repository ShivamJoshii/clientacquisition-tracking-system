import Link from 'next/link'
import { PERFORMANCE, SCREENS, type Rep } from '@/lib/auth'

export default function Nav({ rep, active }: { rep: Rep; active?: string }) {
  const links = SCREENS.filter((s) => rep.roles.includes(s.role)).map((s) => ({ href: s.href, label: s.label }))
  links.push(PERFORMANCE)
  if (rep.roles.includes('manager')) links.push({ href: '/admin', label: 'Admin' })
  return (
    <header className="nav">
      <strong>Sales EOD</strong>
      <nav>
        {links.length > 1 &&
          links.map((l) => (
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

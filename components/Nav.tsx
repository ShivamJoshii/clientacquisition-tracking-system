import Link from 'next/link'
import { BarChart3, ClipboardList, KeyRound, LayoutDashboard, LogOut, PhoneCall, PhoneForwarded, Settings, TrendingUp, Users } from 'lucide-react'
import { PERFORMANCE, SCREENS, type Rep } from '@/lib/auth'

const ICONS: Record<string, typeof Users> = {
  '/dashboard': LayoutDashboard, '/leads': Users, '/calls': PhoneCall, '/setter': ClipboardList,
  '/triager': PhoneForwarded, '/performance': TrendingUp, '/admin': Settings,
}
const initials = (name: string) => name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()

// Sidebar on a desktop; a top bar and a bottom tab bar on a phone.
export default function Nav({ rep, active }: { rep: Rep; active?: string }) {
  const links = SCREENS.filter((s) => rep.roles.includes(s.role)).map((s) => ({ href: s.href, label: s.label }))
  links.push(PERFORMANCE)
  if (rep.roles.includes('manager')) links.push({ href: '/admin', label: 'Admin' })
  return (
    <header className="nav">
      <Link href="/" className="brand" aria-label="Sales EOD home">
        <span className="mark" aria-hidden="true"><BarChart3 size={18} strokeWidth={2.5} /></span>
        <strong>Sales EOD</strong>
      </Link>
      <nav aria-label="Main">
        {links.map((l) => {
          const Icon = ICONS[l.href] ?? Users
          return (
            <Link key={l.href} href={l.href} className={active === l.href ? 'on' : ''} aria-current={active === l.href ? 'page' : undefined}>
              <Icon size={18} aria-hidden="true" />
              <span>{l.label}</span>
            </Link>
          )
        })}
      </nav>
      <form action="/auth/signout" method="post" className="who">
        <span className="avatar" aria-hidden="true">{initials(rep.name)}</span>
        <span className="who-name">
          {rep.name}
          <small className="cap">{rep.roles.join(' · ')}</small>
        </span>
        <Link href="/account/password" title="Change password" aria-label="Change password"><KeyRound size={17} /></Link>
        <button className="link" title="Sign out" aria-label="Sign out"><LogOut size={17} /></button>
      </form>
    </header>
  )
}

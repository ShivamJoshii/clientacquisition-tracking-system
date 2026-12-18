import Link from 'next/link'
import { MessageCircle, BarChart3, ChevronsUpDown, ClipboardList, KeyRound, Layers, Plus, X, LayoutDashboard, LogOut, PhoneCall, PhoneForwarded, Settings, TrendingUp, Users } from 'lucide-react'
import { PERFORMANCE, PIPELINE, SCREENS, roleLabel, type Rep } from '@/lib/auth'

const ICONS: Record<string, typeof Users> = {
  '/dashboard': LayoutDashboard, '/leads': Users, '/calls': PhoneCall, '/setter': ClipboardList, '/dm': MessageCircle,
  '/triager': PhoneForwarded, '/pipeline': Layers, '/performance': TrendingUp, '/admin': Settings,
}
const initials = (name: string) => name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()

// A top bar; on a phone the links sit in a bottom tab bar.
export default function Nav({ rep, active }: { rep: Rep; active?: string }) {
  const links = SCREENS.filter((s) => rep.roles.includes(s.role)).map((s) => ({ href: s.href, label: s.label }))
  links.push(PIPELINE, PERFORMANCE)
  if (rep.roles.includes('manager')) links.push({ href: '/admin', label: 'Admin' })
  const quick = [
    rep.roles.includes('setter') && { href: '/setter#add-lead', label: 'Add a lead' },
    rep.roles.includes('dm_setter') && !rep.roles.includes('setter') && { href: '/dm#add-lead', label: 'Add a lead' },
    rep.roles.includes('triager') && !rep.roles.includes('setter') && !rep.roles.includes('dm_setter') && { href: '/triager#add-triage', label: 'Log a triage call' },
    rep.roles.includes('closer') && { href: '/calls', label: 'Log a call' },
    rep.roles.includes('manager') && { href: '/leads', label: 'Find a lead' },
    rep.roles.includes('manager') && { href: '/admin', label: 'Add a rep' },
  ].filter(Boolean).slice(0, 3) as { href: string; label: string }[]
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
      <details className="who" data-menu>
        <summary aria-label={`Account menu for ${rep.name}`}>
          <span className="avatar" aria-hidden="true">{initials(rep.name)}</span>
          <span className="who-name">
            {rep.name}
            <small>{rep.roles.map(roleLabel).join(' · ')}</small>
          </span>
          <span className="swap" aria-hidden="true">
            <ChevronsUpDown size={16} />
            <X size={16} />
          </span>
        </summary>
        <div className="menu">
          <Link href="/account/password"><KeyRound size={16} aria-hidden="true" /> Change password</Link>
          <form action="/auth/signout" method="post">
            <button className="link"><LogOut size={16} aria-hidden="true" /> Sign out</button>
          </form>
        </div>
      </details>
      {quick.length > 0 && (
        <details className="quick" data-menu>
          <summary aria-label="Quick actions">
            <span className="swap" aria-hidden="true">
              <Plus size={20} />
              <X size={20} />
            </span>
          </summary>
          <div className="goo">
            {quick.map((q, i) => (
              <Link key={q.href} href={q.href} style={{ '--i': i + 1 } as React.CSSProperties}>{q.label}</Link>
            ))}
          </div>
          <svg width="0" height="0" aria-hidden="true">
            <filter id="goo">
              <feGaussianBlur in="SourceGraphic" stdDeviation="7" result="b" />
              <feColorMatrix in="b" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9" result="g" />
              <feComposite in="SourceGraphic" in2="g" operator="atop" />
            </filter>
          </svg>
        </details>
      )}
    </header>
  )
}
